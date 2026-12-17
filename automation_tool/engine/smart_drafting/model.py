"""Lines of a drawing in the work frame, as the analysis sees them."""
from dataclasses import dataclass, field
from functools import cached_property
from math import atan2

import numpy as np
from shapely import STRtree
from shapely.geometry import LineString, Point

from engine.boundary.core import BoundaryError, is_lonlat
from engine.smart_drafting.frame import WorkFrame

LINE_LAYERS = (
    "road_left_edges", "road_right_edges", "road_centerlines", "observed_road_edges",
    "plat_boc_edges", "plat_row_edges", "plat_eoc_edges", "plat_boc_centerlines",
)
OUTLINE_LAYERS = ("engineering_buildings", "boundary")
# Measured corner arcs of the run. They are read for joins and radii, and never changed here.
ARC_LAYER = "plat_corner_arcs"
EDGE_KIND = {"road_left_edges": "modeled", "road_right_edges": "modeled", "plat_boc_edges": "BOC",
             "plat_row_edges": "ROW", "plat_eoc_edges": "EOC"}
CENTRE_KIND = {"road_centerlines": "modeled", "plat_boc_centerlines": "BOC"}
# Lines of one group may join each other. A curb never joins a right-of-way line, however close it is.
GROUPS = {"road_left_edges": "modeled edge", "road_right_edges": "modeled edge", "road_centerlines": "centreline",
          "plat_boc_edges": "BOC", "plat_row_edges": "ROW", "plat_eoc_edges": "EOC", "plat_boc_centerlines": "BOC centreline",
          "plat_corner_arcs": "BOC", "observed_road_edges": "drawn", "engineering_buildings": "building", "boundary": "boundary"}
MAX_LINES = 20_000
MAX_POINTS = 500_000
SAME_POINT_M = 0.001


def text_key(value) -> str:
    return " ".join(str(value).split()).lower() if isinstance(value, (str, int)) else ""


@dataclass(eq=False)
class Line:
    id: str
    layer: str
    lonlat: list[tuple[float, float]]
    properties: dict
    xy: np.ndarray
    arcs: list[tuple[int, int]] = field(default_factory=list)

    @cached_property
    def closed(self) -> bool:
        return len(self.lonlat) > 3 and self.lonlat[0] == self.lonlat[-1]

    @cached_property
    def geometry(self) -> LineString:
        return LineString(self.xy)

    @cached_property
    def locked(self) -> frozenset[int]:
        places = self.properties.get("locked_vertices")
        wanted = {tuple(item) for item in places if isinstance(item, list)} if isinstance(places, list) else set()
        return frozenset(index for index, point in enumerate(self.lonlat) if point in wanted)

    @cached_property
    def in_arc(self) -> frozenset[int]:
        """Vertices that only sample an arc. The arc is the geometry, so they are not judged one by one."""
        return frozenset(index for start, end in self.arcs for index in range(start, end + 1))

    @property
    def editable(self) -> bool:
        return self.layer != ARC_LAYER

    @cached_property
    def stations(self) -> np.ndarray:
        """Distance along the line to each vertex."""
        return np.concatenate(([0.0], np.cumsum(np.hypot(*np.diff(self.xy, axis=0).T))))

    @property
    def group(self) -> str:
        return GROUPS.get(self.layer, self.layer)

    @property
    def road_key(self) -> str:
        modeled = "modeled" in (EDGE_KIND.get(self.layer), CENTRE_KIND.get(self.layer))
        return text_key(self.properties.get("road_id" if modeled else "road"))

    @property
    def name(self) -> str:
        return str(self.properties.get("name") or self.properties.get("road") or self.layer)

    @property
    def level(self) -> str:
        """Roads on different levels cross without meeting."""
        bridge = text_key(self.properties.get("bridge")) not in ("", "no", "nan", "none")
        tunnel = text_key(self.properties.get("tunnel")) not in ("", "no", "nan", "none")
        return f"{self.properties.get('level', self.properties.get('layer') or '0')}{'b' if bridge else ''}{'t' if tunnel else ''}"


def arc_spans(lonlat, arcs) -> list[tuple[int, int]]:
    """Index ranges of the vertex runs that are stored as true arcs."""
    if not isinstance(arcs, list):
        return []
    starts: dict[tuple, list[int]] = {}
    for index, point in enumerate(lonlat):
        starts.setdefault(point, []).append(index)
    spans = []
    for arc in arcs:
        if not isinstance(arc, list) or len(arc) < 3 or not all(isinstance(point, list) and len(point) == 2 for point in arc):
            continue
        run = [tuple(point) for point in arc]
        for start in starts.get(run[0], ()):
            if lonlat[start:start + len(run)] == run:
                spans.append((start, start + len(run) - 1))
                break
    return sorted(spans)


def make_line(frame: WorkFrame, line_id: str, layer: str, lonlat, properties) -> Line:
    points = [(float(lon), float(lat)) for lon, lat in lonlat]
    return Line(line_id, layer, points, properties, frame.to_local(points), arc_spans(points, properties.get("corner_fit_arcs")))


def read_lines(frame: WorkFrame, submitted) -> list[Line]:
    """Validate the lines a browser sends and place them in the work frame."""
    if not isinstance(submitted, list) or len(submitted) > MAX_LINES:
        raise BoundaryError("invalid_drafting_lines", f"Send a list of at most {MAX_LINES:,} lines.", 400)
    lines, seen, total = [], set(), 0
    for item in submitted:
        points = item.get("points") if isinstance(item, dict) else None
        if (not isinstance(points, list) or len(points) < 2 or not isinstance(item.get("id"), str) or item["id"] in seen
                or item.get("layer") not in LINE_LAYERS + OUTLINE_LAYERS or not isinstance(item.get("properties", {}), dict)
                or not all(isinstance(point, list) and len(point) == 2 and is_lonlat(point) for point in points)):
            raise BoundaryError("invalid_drafting_lines", "Every line needs its own id, a known layer and at least two WGS84 points.", 400)
        total += len(points)
        if total > MAX_POINTS:
            raise BoundaryError("drafting_too_large", "Select a smaller area to analyse.", 413)
        seen.add(item["id"])
        lines.append(make_line(frame, item["id"], item["layer"], points, item.get("properties", {})))
    return lines


class Drawing:
    """All lines, with an index to find neighbours quickly."""

    def __init__(self, frame: WorkFrame, lines: list[Line]):
        self.frame = frame
        self.lines = lines
        self.by_id = {line.id: line for line in lines}
        self._tree = STRtree([line.geometry for line in lines])

    def near(self, geometry, distance: float = 0.0) -> list[Line]:
        return [self.lines[index] for index in sorted(self._tree.query(geometry, predicate="dwithin", distance=distance))]

    def ends(self, line: Line):
        """The two end vertices of an open line."""
        return [] if line.closed else [(0, line.xy[0]), (len(line.xy) - 1, line.xy[-1])]

    def joined(self, line: Line, point, tolerance: float = SAME_POINT_M) -> list[Line]:
        """Other lines of the same group that touch a position."""
        return [other for other in self.near(Point(point), tolerance) if other is not line and other.group == line.group]


def unit(vector) -> np.ndarray:
    length = float(np.hypot(*vector))
    return np.asarray(vector, dtype=float) / length if length > 1e-12 else np.zeros(2)


def cross(a, b) -> float:
    return float(a[0] * b[1] - a[1] * b[0])


def turn_between(a, b) -> float:
    """Signed angle from one direction to another, in radians."""
    return atan2(cross(a, b), float(a[0] * b[0] + a[1] * b[1]))


def turns(xy: np.ndarray) -> np.ndarray:
    """Signed turn at each inner vertex, in radians. Entry i belongs to vertex i + 1."""
    steps = np.diff(xy, axis=0)
    a, b = steps[:-1], steps[1:]
    return np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(axis=1))


def distance_to_segment(point, a, b) -> float:
    along = b - a
    size = float(along @ along)
    t = 0.0 if size == 0 else min(1.0, max(0.0, float((point - a) @ along) / size))
    return float(np.hypot(*(point - a - t * along)))
