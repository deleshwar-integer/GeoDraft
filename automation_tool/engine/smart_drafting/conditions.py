"""Find geometry problems with fixed rules. The same drawing and settings always give the same findings."""
from dataclasses import dataclass, field
from math import degrees, hypot, radians

import numpy as np
from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import nearest_points

from engine.smart_drafting.edits import arc_breaks, arc_of, bumps, coarse_runs, end_ray, simplify_indices
from engine.smart_drafting.model import ARC_LAYER, EDGE_KIND, SAME_POINT_M, Drawing, Line, turns
from engine.smart_drafting.roads import MAX_HALF_WIDTH_M, Road
from engine.smart_drafting.settings import Settings

CONDITIONS = {
    "disconnected_endpoint": "Disconnected endpoint",
    "near_miss": "Near-miss junction",
    "overshoot": "Overshoot",
    "undershoot": "Undershoot",
    "duplicate_vertex": "Duplicate vertices",
    "duplicate_segment": "Duplicate line",
    "redundant_vertices": "Unnecessary vertices",
    "coarse_curve": "Too few curve vertices",
    "vertex_outlier": "Vertex out of place",
    "vertex_cluster": "Several vertices out of place",
    "sharp_corner": "Sharp corner",
    "self_intersection": "Line crosses itself",
    "invalid_topology": "Road edges cross",
    "curve_discontinuity": "Curve does not meet its straight smoothly",
    "width_deviation": "Width differs from the verified width",
    "junction_geometry": "Width differs inside a junction",
    "centreline_offset": "Centreline is not in the middle",
    "parallel_misalignment": "Edge is not parallel",
    "paired_displacement": "Road is displaced, width is correct",
    "edge_displacement": "Whole edge is displaced",
    "reference_mismatch": "Edge differs from the reference",
    "uncertain_reference": "Reference is uncertain",
    "low_quality_reference": "Reference quality is low",
    "occluded_evidence": "Reference is hidden or unclear",
}
# Measured arcs further away than this belong to another junction and say nothing about this corner.
CORNER_EVIDENCE_M = 45.0
# Both segments at a corner must be at least this long. Square ends across a road are shorter.
CORNER_LEG_M = 4.0


@dataclass(eq=False)
class Finding:
    type: str
    severity: str
    message: str
    lines: tuple[Line, ...] = ()
    at: np.ndarray | None = None
    vertices: dict[str, list[int]] = field(default_factory=dict)
    measurements: dict = field(default_factory=dict)
    evidence: str = "geometry"
    data: dict = field(default_factory=dict)
    candidates: list = field(default_factory=list)


@dataclass(eq=False)
class Scene:
    """Everything the detectors look at."""
    drawing: Drawing
    roads: list[Road]
    settings: Settings
    boundary: Polygon | None = None
    sources: list = field(default_factory=list)
    # Pairs of road keys that the extraction found to meet at a junction.
    meets: frozenset = frozenset()

    def may_meet(self, a: Line, b: Line) -> str | None:
        """Why two lines may join, or None when they must not. Being close is not a reason by itself."""
        if ARC_LAYER in (a.layer, b.layer):
            return "corner arc"
        if a.level != b.level:
            return None
        if not a.road_key or not b.road_key:
            return "no road"
        if a.road_key == b.road_key:
            return "same road"
        return "junction" if frozenset((a.road_key, b.road_key)) in self.meets else "unproven"


def find_ends(scene: Scene):
    """Line ends that should touch another line and do not."""
    drawing, limits = scene.drawing, scene.settings
    reach = max(limits.endpoint_gap_m, limits.overshoot_m)
    paired = set()
    for line in drawing.lines:
        if not line.editable or line.layer in ("engineering_buildings", "boundary"):
            continue
        for end, point in drawing.ends(line):
            place = Point(point)
            clipped = scene.boundary is not None and scene.boundary.exterior.distance(place) < 0.05
            if clipped or drawing.joined(line, point, SAME_POINT_M * 2):
                continue
            others = [(other, reason) for other in drawing.near(place, reach)
                      if other is not line and other.group == line.group and (reason := scene.may_meet(line, other))]
            finding = (_overshoot(line, end, others, limits) or _open_end(drawing, line, end, others, limits)
                       or _near_miss(line, end, others, limits) or _undershoot(line, end, others, limits))
            if finding is None:
                continue
            key = frozenset((line_id, index) for line_id, indexes in finding.vertices.items() for index in indexes)
            if key not in paired:
                paired.add(key)
                yield finding


def _overshoot(line: Line, end: int, others, limits: Settings) -> Finding | None:
    length, found = line.geometry.length, []
    for other, reason in others:
        if reason == "unproven":
            continue
        hit = line.geometry.intersection(other.geometry)
        for part in getattr(hit, "geoms", [hit]):
            if part.geom_type == "Point":
                station = line.geometry.project(part)
                stub = station if end == 0 else length - station
                if SAME_POINT_M * 2 < stub <= min(limits.overshoot_m, length / 2):
                    found.append((stub, other, reason, station, np.array(part.coords[0])))
    if len(found) != 1:
        return None
    stub, other, reason, station, crossing = found[0]
    return Finding("overshoot", "medium", f"This end runs {stub:.3f} m past the line it meets.", (line, other), crossing, {line.id: [end]},
                   {"overshoot_m": stub, "reason": reason}, data={"end": end, "station": station, "point": crossing})


def _open_end(drawing: Drawing, line: Line, end: int, others, limits: Settings) -> Finding | None:
    point = line.xy[end]
    near = [(hypot(*(other.xy[index] - point)), other.id, index, other, reason) for other, reason in others for index, _ in drawing.ends(other)]
    near = [item for item in near if item[0] <= limits.endpoint_gap_m]
    if not near:
        return None
    gap, _, index, other, reason = min(near, key=lambda item: item[:3])
    return Finding("disconnected_endpoint", "low" if reason == "unproven" else "high", f"Two line ends are {gap:.3f} m apart.", (line, other), (point + other.xy[index]) / 2,
                   {line.id: [end], other.id: [index]}, {"gap_m": gap, "reason": reason}, data={"end": end, "other_end": index, "reason": reason})


def _near_miss(line: Line, end: int, others, limits: Settings) -> Finding | None:
    point = line.xy[end]
    near = [(other.geometry.distance(Point(point)), other.id, other, reason) for other, reason in others]
    near = [item for item in near if item[0] <= limits.endpoint_gap_m]
    if not near:
        return None
    gap, _, other, reason = min(near, key=lambda item: item[:2])
    target = np.array(nearest_points(Point(point), other.geometry)[1].coords[0])
    return Finding("near_miss", "low" if reason == "unproven" else "high", f"This end stops {gap:.3f} m beside another line.", (line, other), point,
                   {line.id: [end]}, {"gap_m": gap, "reason": reason}, data={"end": end, "target": target, "reason": reason})


def _undershoot(line: Line, end: int, others, limits: Settings) -> Finding | None:
    ray, start = LineString(end_ray(line, end, limits.overshoot_m)), Point(line.xy[end])
    hits = [(start.distance(hit), other.id, other, reason, np.array(nearest_points(start, hit)[1].coords[0])) for other, reason in others
            if reason != "unproven" and not (hit := ray.intersection(other.geometry)).is_empty]
    if not hits:
        return None
    gap, _, other, reason, target = min(hits, key=lambda item: item[:2])
    return Finding("undershoot", "medium", f"This end stops {gap:.3f} m short of the line ahead of it.", (line, other), line.xy[end], {line.id: [end]},
                   {"gap_m": gap, "reason": reason}, data={"end": end, "target": target, "reason": reason})


def find_duplicates(scene: Scene):
    limits = scene.settings
    for line in scene.drawing.lines:
        if not line.editable:
            continue
        steps = np.diff(line.stations)
        close = [int(index) + 1 for index in np.flatnonzero(steps <= limits.duplicate_m) if not {index, index + 1} <= line.in_arc]
        if close:
            text = "One vertex repeats the one before it." if len(close) == 1 else f"{len(close)} vertices repeat the one before them."
            yield Finding("duplicate_vertex", "low", text, (line,), line.xy[close[0]], {line.id: close}, {"count": len(close), "distance_m": float(steps[close[0] - 1])})
        for other in scene.drawing.near(line.geometry, limits.duplicate_m):
            # The longer line is kept. Between equals it is the one with the later id that stays.
            if other is line or other.layer != line.layer or (other.geometry.length, other.id) < (line.geometry.length, line.id):
                continue
            probes = [Point(point) for point in line.xy] + [line.geometry.interpolate(share, normalized=True) for share in np.linspace(0.02, 0.98, 25)]
            if all(other.geometry.distance(probe) <= limits.duplicate_m for probe in probes):
                middle = np.array(line.geometry.interpolate(0.5, normalized=True).coords[0])
                yield Finding("duplicate_segment", "medium", "This line lies on top of another line of the same layer.", (line, other), middle,
                              {line.id: list(range(len(line.xy)))}, {"length_m": line.geometry.length})
                break


def _held_vertices(drawing: Drawing, line: Line) -> set[int]:
    """Vertices that must stay: locked ones, and ones where another line joins."""
    held = set(line.locked)
    for other in drawing.near(line.geometry, SAME_POINT_M * 2):
        if other is line or other.group != line.group:
            continue
        for _, point in drawing.ends(other):
            if line.geometry.distance(Point(point)) <= SAME_POINT_M * 2:
                held.add(int(np.hypot(*(line.xy - point).T).argmin()))
    return held


def _corner_arcs(drawing: Drawing) -> list[tuple[np.ndarray, float]]:
    """Middle and radius of every curb arc in the drawing. Cul-de-sac ends are no evidence for corners."""
    found = []
    for line in drawing.lines:
        if line.layer == ARC_LAYER:
            spans = [] if line.properties.get("kind") == "Road end" else [(0, len(line.xy) - 1)]
        else:
            spans = line.arcs if line.layer in EDGE_KIND else []
        for a, b in spans:
            arc = arc_of(line.xy[a:b + 1])
            if arc:
                found.append((line.xy[(a + b) // 2], arc[1]))
    return found


def find_shape(scene: Scene):
    """Problems inside one line."""
    drawing, arcs = scene.drawing, _corner_arcs(scene.drawing)
    centre_of = {edge.id: (road, road.centres) for road in scene.roads for edge in road.edges}
    centre_of |= {centre.id: (road, []) for road in scene.roads for centre in road.centres}
    for line in drawing.lines:
        if not line.editable or line.layer == "boundary":
            continue
        if not line.geometry.is_simple:
            yield from _self_crossing(line)
        if line.layer == "engineering_buildings":
            continue
        yield from _vertex_spacing(scene, line)
        yield from _stray_vertices(scene, line, centre_of.get(line.id))
        for a, b in line.arcs:
            worst = max(arc_breaks(line, (a, b)))
            if radians(scene.settings.tangent_break_deg) < worst < radians(60):
                yield Finding("curve_discontinuity", "medium", f"The arc meets its straight at an angle of {degrees(worst):.1f} degrees.", (line,), line.xy[a],
                              {line.id: list(range(a, b + 1))}, {"angle_deg": degrees(worst), "radius_m": arc_of(line.xy[a:b + 1])[1]}, data={"span": (a, b)})
        if line.layer in EDGE_KIND or line.layer == "observed_road_edges":
            yield from _corners(scene, line, arcs)


def _vertex_spacing(scene: Scene, line: Line):
    limits = scene.settings
    kept = simplify_indices(line, limits.redundant_tolerance_m, _held_vertices(scene.drawing, line))
    removed = sorted(set(range(len(line.xy))) - set(kept))
    if len(removed) >= 3 and len(removed) >= 0.25 * (len(line.xy) - len(line.in_arc)):
        yield Finding("redundant_vertices", "low", f"{len(removed)} vertices can go without moving the line more than {limits.redundant_tolerance_m:g} m.", (line,),
                      line.xy[removed[0]], {line.id: removed}, {"count": len(removed), "tolerance_m": limits.redundant_tolerance_m}, data={"kept": kept})
    for first, last, gap in coarse_runs(line, limits.curve_gap_m, radians(limits.corner_angle_deg)):
        yield Finding("coarse_curve", "low", f"The chords of this curve are up to {gap:.3f} m inside the curve through its vertices.", (line,),
                      line.xy[(first + last) // 2], {line.id: list(range(first, last + 1))}, {"chord_gap_m": gap}, data={"first": first, "last": last})


def _stray_vertices(scene: Scene, line: Line, road: tuple[Road, list[Line]] | None):
    limit = scene.settings.outlier_m
    for first, last, far in bumps(line, limit):
        if road and _follows(line, road[1], first, last, limit):
            # The whole road makes this move. It is reported once, on the centreline.
            continue
        count = last - first + 1
        kind, text = ("vertex_outlier", "One vertex is") if count == 1 else ("vertex_cluster", f"{count} neighbouring vertices are")
        followers = tuple(edge for other in scene.roads if line in other.centres for edge in other.edges if edge.geometry.distance(Point(line.xy[first])) < MAX_HALF_WIDTH_M)
        yield Finding(kind, "high" if abs(far) > 3 * limit and not followers else "medium", f"{text} {abs(far):.3f} m away from the line through the vertices around.",
                      (line, *followers), line.xy[(first + last) // 2], {line.id: list(range(first, last + 1))}, {"offset_m": abs(far), "count": count},
                      data={"first": first, "last": last, "followers": followers})


def _follows(line: Line, centres: list[Line], first: int, last: int, limit: float) -> bool:
    """An edge keeps its distance to the centreline here, so the centreline has the same shape."""
    if not centres:
        return False
    gaps = [min(centre.geometry.distance(Point(point)) for centre in centres) for point in line.xy[first - 1:last + 2]]
    return max(gaps) - min(gaps) < limit / 2


def _corners(scene: Scene, line: Line, arcs):
    if len(line.xy) < 3:
        return
    steps = np.diff(line.stations)
    for index, angle in enumerate(np.abs(turns(line.xy)), start=1):
        if not radians(scene.settings.corner_angle_deg) < angle < radians(160) or index in line.in_arc or min(steps[index - 1], steps[index]) < CORNER_LEG_M:
            continue
        near = sorted((float(hypot(*(middle - line.xy[index]))), radius) for middle, radius in arcs)
        radii = [radius for distance, radius in near if distance <= CORNER_EVIDENCE_M][:3]
        yield Finding("sharp_corner", "medium" if radii else "low", f"The edge turns {degrees(angle):.0f} degrees at one vertex.", (line,), line.xy[index], {line.id: [index]},
                      {"angle_deg": degrees(angle), "nearby_radii_m": [round(radius, 3) for radius in radii]}, data={"index": index, "radii": radii})


def _self_crossing(line: Line):
    """The first place where a line crosses itself."""
    pieces = [LineString(line.xy[index:index + 2]) for index in range(len(line.xy) - 1)]
    final = len(pieces) - 1
    for a, b in sorted(zip(*STRtree(pieces).query(pieces, predicate="intersects"))):
        if b <= a + 1 or (line.closed and a == 0 and b == final):
            continue
        hit = nearest_points(pieces[a].intersection(pieces[b]), Point(line.xy[a]))[0]
        point = np.array(hit.coords[0])
        loop = float(line.stations[b] + hypot(*(point - line.xy[b])) - line.stations[a] - hypot(*(point - line.xy[a])))
        yield Finding("self_intersection", "high", f"The line crosses itself and makes a loop of {loop:.3f} m.", (line,), point,
                      {line.id: list(range(int(a) + 1, int(b) + 1))}, {"loop_m": loop}, data={"first": int(a), "last": int(b), "point": point})
        return


def find_crossing_edges(scene: Scene):
    """Edges of one road that cross each other away from their ends."""
    for road in scene.roads:
        for index, line in enumerate(road.edges):
            for other in road.edges[index + 1:]:
                if not line.geometry.crosses(other.geometry):
                    continue
                point = line.geometry.intersection(other.geometry).representative_point()
                stations = [(item.geometry.project(point), item.geometry.length) for item in (line, other)]
                inside = min(min(at, length - at) for at, length in stations)
                if inside > scene.settings.overshoot_m:
                    yield Finding("invalid_topology", "high", f"Two edges of {road.name} cross each other.", (line, other), np.array(point.coords[0]),
                                  measurements={"from_end_m": inside})
