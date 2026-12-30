"""Road cross-sections: width and placement measured square to the centreline, station by station."""
from dataclasses import dataclass, field
from functools import cached_property
from math import hypot, radians

import numpy as np
import shapely
from shapely.geometry import LineString, Point

from engine.smart_drafting.model import CENTRE_KIND, EDGE_KIND, Drawing, Line, text_key, turns, unit

MAX_HALF_WIDTH_M = 40.0
STATION_STEP_M = 5.0
# A field width is applied to a centreline no further away than this.
FIELD_WIDTH_REACH_M = 30.0
# Parts of one centreline are cut at junctions. Further apart than this they are separate roads.
CHAIN_GAP_M = 40.0
SHARP_BEND_RAD = radians(4)


@dataclass(frozen=True)
class VerifiedWidth:
    """A width measured in the field. ``at`` is a position in the work frame, or None for the whole road."""
    key: str
    kind: str
    width_m: float
    at: tuple[float, float] | None
    source: str


@dataclass(eq=False)
class Section:
    station: float
    point: np.ndarray
    normal: np.ndarray
    left: float | None
    right: float | None
    left_line: Line | None
    right_line: Line | None
    # Direction of the edge segment on each side.
    left_along: np.ndarray
    right_along: np.ndarray
    # The centreline bends here, so a line square to it does not measure the width.
    at_bend: bool

    @property
    def width(self):
        return None if self.left is None or self.right is None else self.left + self.right


@dataclass(frozen=True)
class _Place:
    """Where one centreline part lies along its whole road."""
    chain: int
    offset: float
    reversed: bool


@dataclass(eq=False)
class Road:
    key: str
    kind: str
    name: str
    centres: list[Line] = field(default_factory=list)
    edges: list[Line] = field(default_factory=list)
    widths: list[VerifiedWidth] = field(default_factory=list)
    _before: dict = field(default_factory=dict)

    @cached_property
    def _places(self) -> dict[str, _Place]:
        """Parts of a centreline that was cut at junctions, put back in order along the road."""
        places, waiting, chain = {}, list(self.centres), 0
        while waiting:
            first = waiting.pop(0)
            places[first.id] = _Place(chain, 0.0, False)
            low, high, start, end = 0.0, first.geometry.length, first.xy[0], first.xy[-1]
            while waiting:
                options = [(float(hypot(*(point - tip))), at_end, backwards, index) for index, line in enumerate(waiting)
                           for at_end, tip in ((True, end), (False, start)) for backwards, point in ((False, line.xy[0]), (True, line.xy[-1]))]
                gap, at_end, backwards, index = min(options)
                if gap > CHAIN_GAP_M:
                    break
                line = waiting.pop(index)
                near, far = (line.xy[-1], line.xy[0]) if backwards else (line.xy[0], line.xy[-1])
                length = line.geometry.length
                if at_end:
                    places[line.id] = _Place(chain, high + gap, backwards)
                    high, end = high + gap + length, far
                else:
                    # The part runs away from the start of the road, so its own start is the near end.
                    places[line.id] = _Place(chain, low - gap - length, not backwards)
                    low, start = low - gap - length, far
            chain += 1
        return places

    def _along(self, centre: Line, station):
        place = self._places[centre.id]
        return place.offset + (centre.geometry.length - station if place.reversed else station)

    @cached_property
    def _measured(self) -> dict[int, tuple[list[float], list[float]]]:
        """Field widths in order along the road. A width on one part also counts for the parts joined to it."""
        found: dict[int, list[tuple[float, float]]] = {}
        for item in self.widths:
            if item.at is None:
                continue
            point = Point(item.at)
            centre = min(self.centres, key=lambda line: line.geometry.distance(point))
            if centre.geometry.distance(point) < FIELD_WIDTH_REACH_M:
                found.setdefault(self._places[centre.id].chain, []).append((self._along(centre, centre.geometry.project(point)), item.width_m))
        return {chain: tuple(zip(*sorted(values))) for chain, values in found.items()}

    def verified_at(self, centre: Line, station: float) -> float | None:
        """The verified width at a station. It runs straight between field measurements, as the survey step draws it."""
        measured = self._measured.get(self._places[centre.id].chain)
        if measured:
            return float(np.interp(self._along(centre, station), *measured))
        return next((item.width_m for item in self.widths if item.at is None), None)

    def sections_before(self, centre: Line, step: float) -> list["Section"]:
        """Cross-sections of the unchanged drawing. Every candidate is compared with these."""
        key = centre.id, step
        if key not in self._before:
            self._before[key] = cross_sections(centre, self.edges, stations(centre.geometry, step))
        return self._before[key]


def group_roads(drawing: Drawing, widths: list[VerifiedWidth]) -> list[Road]:
    """Match edges to the centreline of the same road. Lines without a road stay out."""
    roads: dict[tuple[str, str], Road] = {}
    for line in drawing.lines:
        kind = EDGE_KIND.get(line.layer)
        if kind and line.road_key:
            roads.setdefault((kind, line.road_key), Road(line.road_key, kind, line.name)).edges.append(line)
    for line in drawing.lines:
        centre_kind = CENTRE_KIND.get(line.layer)
        if not centre_kind or not line.road_key:
            continue
        # One survey centreline serves the curb, right-of-way and pavement edges of its road.
        for kind in (("modeled",) if centre_kind == "modeled" else ("BOC", "ROW", "EOC")):
            if (kind, line.road_key) in roads:
                roads[kind, line.road_key].centres.append(line)
    for item in widths:
        road = roads.get((item.kind, text_key(item.key)))
        if road:
            road.widths.append(item)
    return [road for road in roads.values() if road.centres]


def normal_at(centre: LineString, station: float) -> np.ndarray:
    """Unit vector to the left of travel."""
    half = min(1.0, centre.length / 4)
    a, b = centre.interpolate(max(0.0, station - half)), centre.interpolate(min(centre.length, station + half))
    dx, dy = unit((b.x - a.x, b.y - a.y))
    return np.array((-dy, dx))


def stations(centre: LineString, step: float = STATION_STEP_M) -> np.ndarray:
    count = max(2, int(np.ceil(centre.length / step)))
    # Half a step in from each end, where junction curves and missing caps would distort the width.
    return (np.arange(count) + 0.5) * centre.length / count


def cross_sections(centre: Line, edges: list[Line], at=None) -> list[Section]:
    """Distance from the centreline to the nearest edge on each side, at each station."""
    line = centre.geometry
    at = np.asarray(stations(line) if at is None else at, dtype=float)
    if not len(at):
        return []
    half = min(1.0, line.length / 4)
    places = shapely.line_interpolate_point(line, at)
    points = shapely.get_coordinates(places)
    ahead = shapely.get_coordinates(shapely.line_interpolate_point(line, np.minimum(line.length, at + half)))
    behind = shapely.get_coordinates(shapely.line_interpolate_point(line, np.maximum(0.0, at - half)))
    steps = ahead - behind
    steps /= np.maximum(np.hypot(*steps.T), 1e-12)[:, None]
    normals = np.column_stack((-steps[:, 1], steps[:, 0]))
    gaps, owners, along = _nearest_edges(points, normals, edges)
    bends = np.abs(turns(centre.xy)) if len(centre.xy) > 2 else np.zeros(0)
    sharp = bends > SHARP_BEND_RAD
    widest = np.max([np.where(np.isfinite(gap), gap, 0.0) for gap in gaps], axis=0)
    at_bend = (np.abs(at[:, None] - centre.stations[1:-1][sharp]) < half + widest[:, None] * np.tan(bends[sharp] / 2)).any(axis=1)
    names = [[None if owner < 0 else edges[owner] for owner in side] for side in owners]
    return [Section(float(at[i]), points[i], normals[i], None if names[0][i] is None else float(gaps[0][i]), None if names[1][i] is None else float(gaps[1][i]),
                    names[0][i], names[1][i], along[0][i], along[1][i], bool(at_bend[i])) for i in range(len(at))]


def _nearest_edges(points: np.ndarray, normals: np.ndarray, edges: list[Line]) -> tuple[list[np.ndarray], list[np.ndarray], list[np.ndarray]]:
    """Distance along each normal to the first edge on the left and on the right, which edge it is, and its direction there."""
    count = len(points)
    gaps, owners = [np.full(count, np.inf) for _ in range(2)], [np.full(count, -1) for _ in range(2)]
    along = [np.zeros((count, 2)) for _ in range(2)]
    if not edges:
        return gaps, owners, along
    starts, ends = np.concatenate([edge.xy[:-1] for edge in edges]), np.concatenate([edge.xy[1:] for edge in edges])
    owner = np.repeat(np.arange(len(edges)), [len(edge.xy) - 1 for edge in edges])
    low, high = points.min(axis=0) - MAX_HALF_WIDTH_M, points.max(axis=0) + MAX_HALF_WIDTH_M
    near = (np.maximum(starts, ends) >= low).all(axis=1) & (np.minimum(starts, ends) <= high).all(axis=1)
    starts, steps, owner = starts[near], (ends - starts)[near], owner[near]
    if not len(starts):
        return gaps, owners, along
    offset = starts[None] - points[:, None]
    size = normals[:, None, 0] * steps[None, :, 1] - normals[:, None, 1] * steps[None, :, 0]
    with np.errstate(divide="ignore", invalid="ignore"):
        distance = (offset[..., 0] * steps[None, :, 1] - offset[..., 1] * steps[None, :, 0]) / size
        share = (offset[..., 0] * normals[:, None, 1] - offset[..., 1] * normals[:, None, 0]) / size
    hit = (np.abs(size) > 1e-12) & (share >= -1e-9) & (share <= 1 + 1e-9) & (np.abs(distance) <= MAX_HALF_WIDTH_M)
    for side, sign in enumerate((1, -1)):
        ahead = np.where(hit & (distance * sign >= 0), distance * sign, np.inf)
        best = ahead.argmin(axis=1)
        gaps[side] = ahead[np.arange(count), best]
        owners[side] = np.where(np.isfinite(gaps[side]), owner[best], -1)
        along[side] = steps[best]
    return gaps, owners, along


def runs(flags, longest_gap: int = 1) -> list[tuple[int, int]]:
    """Index ranges where a condition holds at neighbouring stations, allowing short interruptions."""
    found, start, last = [], None, None
    for index, flag in enumerate(flags):
        if flag:
            if start is None or index - last > longest_gap + 1:
                if start is not None:
                    found.append((start, last))
                start = index
            last = index
    if start is not None:
        found.append((start, last))
    return found
