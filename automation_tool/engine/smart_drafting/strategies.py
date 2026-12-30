"""Possible corrections for each finding. Every one is local: vertices outside the affected area keep their coordinates."""
from math import hypot

import numpy as np
from shapely.geometry import LineString, Point
from shapely.ops import nearest_points

from engine.smart_drafting.conditions import Finding, Scene
from engine.smart_drafting.edits import CLEARANCE_M, densify, displace, end_ray, fillet_vertex, line_crossing, move_vertex, smooth_arc, trim_end
from engine.smart_drafting.model import SAME_POINT_M, Line, turns, unit
from engine.smart_drafting.roads import MAX_HALF_WIDTH_M, STATION_STEP_M, normal_at
from engine.smart_drafting.rules import Candidate

STRATEGIES = {
    "vertex_snap": "Local vertex snap",
    "weighted_deformation": "Weighted local deformation",
    "paired_correction": "Paired BOC correction",
    "segment_translation": "Controlled segment translation",
    "endpoint_snap": "Smart endpoint snap",
    "vertex_to_segment": "Vertex-to-segment correction",
    "trim": "Smart trim",
    "extend": "Smart extend",
    "fillet": "Smart fillet",
    "tangency": "Tangency correction",
    "densify": "Adaptive densification",
    "simplify": "Controlled simplification",
    "align": "Smart alignment",
    "manual_qc": "Manual QC",
}
# The strategy each condition normally leads to. The chosen candidate may differ when this one breaks a rule.
USUAL_STRATEGY = {
    "disconnected_endpoint": "endpoint_snap", "near_miss": "vertex_to_segment", "overshoot": "trim", "undershoot": "extend",
    "duplicate_vertex": "simplify", "duplicate_segment": "trim", "redundant_vertices": "simplify", "coarse_curve": "densify",
    "vertex_outlier": "vertex_snap", "vertex_cluster": "weighted_deformation", "sharp_corner": "fillet", "self_intersection": "trim",
    "invalid_topology": "manual_qc", "curve_discontinuity": "tangency", "width_deviation": "align", "junction_geometry": "manual_qc",
    "centreline_offset": "align", "parallel_misalignment": "align", "paired_displacement": "paired_correction",
    "edge_displacement": "segment_translation", "reference_mismatch": "align", "uncertain_reference": "manual_qc",
    "low_quality_reference": "manual_qc", "occluded_evidence": "manual_qc",
}
MANUAL_REASONS = {
    "disconnected_endpoint": "Nothing in the data shows that these two roads meet, and being close is not enough to join them.",
    "near_miss": "Nothing in the data shows that these two roads meet, and being close is not enough to join them.",
    "sharp_corner": "No measured curve near this corner gives a radius that fits. Fillet it by hand with a known radius.",
    "self_intersection": "The loop is too large to remove safely.",
    "invalid_topology": "Either edge could be the wrong one.",
    "junction_geometry": "Changing the width here would also change the junction. Compare the corner with a reference first.",
    "uncertain_reference": "The reference is not accurate enough to move geometry.",
    "low_quality_reference": "Add a survey or a reference with a known accuracy to place geometry.",
    "occluded_evidence": "Check the hidden parts on site or with another source.",
}
MIN_TAPER_M = 3.0
UNEVEN_M = 0.01


def _keep(line: Line, removed) -> list:
    removed = set(removed)
    return [index for index in range(len(line.xy)) if index not in removed]


def _join(scene: Scene, finding: Finding):
    line, other = finding.lines
    end, other_end = finding.data["end"], finding.data["other_end"]
    if finding.data["reason"] == "unproven":
        return
    p, q = line.xy[end], other.xy[other_end]
    yield Candidate("endpoint_snap", {line.id: move_vertex(line, end, q)}, "Moves one end onto the other.")
    if not other.editable:
        return
    yield Candidate("endpoint_snap", {other.id: move_vertex(other, other_end, p)}, "Moves the other end instead.")
    (_, far), (_, other_far) = end_ray(line, end, 1.0), end_ray(other, other_end, 1.0)
    corner = line_crossing(p, unit(far - p), q, unit(other_far - q))
    if corner is not None and max(hypot(*(corner - p)), hypot(*(corner - q))) <= 2 * scene.settings.endpoint_gap_m:
        yield Candidate("extend", {line.id: move_vertex(line, end, corner), other.id: move_vertex(other, other_end, corner)}, "Carries both lines on to where they cross.")


def _touch(scene: Scene, finding: Finding):
    line, other = finding.lines
    end = finding.data["end"]
    if finding.data["reason"] == "unproven":
        return
    yield Candidate("vertex_to_segment", {line.id: move_vertex(line, end, finding.data["target"])}, "Moves the end to the nearest point of the other line.")
    ray, start = LineString(end_ray(line, end, 2 * scene.settings.endpoint_gap_m)), Point(line.xy[end])
    hit = ray.intersection(other.geometry)
    if not hit.is_empty:
        target = np.array(nearest_points(start, hit)[1].coords[0])
        yield Candidate("extend", {line.id: move_vertex(line, end, target)}, "Keeps the direction and runs on to the other line.")


def _extend(scene: Scene, finding: Finding):
    line, end, target = finding.lines[0], finding.data["end"], finding.data["target"]
    vertices = list(range(len(line.xy)))
    if end in line.locked or end in line.in_arc:
        vertices = [target, *vertices] if end == 0 else [*vertices, target]
    else:
        vertices[end] = target
    yield Candidate("extend", {line.id: vertices}, "Keeps the direction and runs on to the line ahead.", parameters={"distance_m": finding.measurements["gap_m"]})


def _trim(scene: Scene, finding: Finding):
    line = finding.lines[0]
    vertices = trim_end(line, finding.data["end"], finding.data["station"], finding.data["point"])
    if vertices:
        yield Candidate("trim", {line.id: vertices}, "Cuts the line where it meets the other one.", parameters={"distance_m": finding.measurements["overshoot_m"]})


def _drop_duplicates(scene: Scene, finding: Finding):
    line = finding.lines[0]
    final = len(line.xy) - 1
    # Between two equal vertices the locked one or the line end stays.
    removed = [index - 1 if index == final or index in line.locked else index for index in finding.vertices[line.id]]
    yield Candidate("simplify", {line.id: _keep(line, removed)}, "Removes the repeats. The line keeps its shape.", parameters={"removed": len(removed)})


def _drop_line(scene: Scene, finding: Finding):
    yield Candidate("trim", {finding.lines[0].id: None}, "Removes the copy and keeps the longer line.")


def _simplify(scene: Scene, finding: Finding):
    line = finding.lines[0]
    yield Candidate("simplify", {line.id: list(finding.data["kept"])}, "Removes vertices that add no shape. Arcs, locked vertices and joins stay.",
                    parameters={"tolerance_m": scene.settings.redundant_tolerance_m})


def _densify(scene: Scene, finding: Finding):
    line = finding.lines[0]
    vertices = densify(line, finding.data["first"], finding.data["last"], scene.settings.curve_gap_m)
    if len(vertices) > len(line.xy):
        yield Candidate("densify", {line.id: vertices}, "Adds vertices on the curve through the existing ones. No existing vertex moves.", parameters={"added": len(vertices) - len(line.xy)})


def _flatten(scene: Scene, finding: Finding):
    """Put stray vertices back on the line between the good vertices on each side."""
    line, first, last = finding.lines[0], finding.data["first"], finding.data["last"]
    a, b = line.xy[first - 1], line.xy[last + 1]
    along = unit(b - a)
    vertices = [a + along * ((line.xy[index] - a) @ along) if first <= index <= last else index for index in range(len(line.xy))]
    single = first == last
    if finding.data["followers"]:
        yield from _flatten_road(scene, finding, vertices)
        return
    yield Candidate("vertex_snap" if single else "weighted_deformation", {line.id: vertices},
                    "Moves only this vertex." if single else "Moves only these vertices, each by its own distance.", parameters={"fixed_anchors": 2})


def _flatten_road(scene: Scene, finding: Finding, vertices):
    """The edges follow the centreline, so all of them move together and the width stays."""
    line, first, last = finding.lines[0], finding.data["first"], finding.data["last"]
    places, values = [line.stations[first - 1]], [0.0]
    for index in range(first, last + 1):
        places.append(line.stations[index])
        values.append(float((vertices[index] - line.xy[index]) @ normal_at(line.geometry, line.stations[index])))
    shift = _Shift(scene, line, [*places, line.stations[last + 1]], list(finding.lines), fade=0.0)
    made = shift.candidate("paired_correction", [(item, [*values, 0.0]) for item in finding.data["followers"]],
                           "Moves the centreline and both edges by the same distance, so the width does not change.", "geometry")
    made.lines[line.id] = vertices
    yield made


def _fillet(scene: Scene, finding: Finding):
    line = finding.lines[0]
    for radius in dict.fromkeys(round(radius, 3) for radius in finding.data["radii"]):
        made = fillet_vertex(line, finding.data["index"], radius)
        if made:
            yield Candidate("fillet", {line.id: made[0]}, f"Uses the {radius:.3f} m radius of a measured curve nearby.", parameters={"radius_m": radius}, arcs={line.id: made[1]})


def _untangle(scene: Scene, finding: Finding):
    line, data = finding.lines[0], finding.data
    if finding.measurements["loop_m"] <= scene.settings.overshoot_m:
        vertices = [*range(data["first"] + 1), data["point"], *range(data["last"] + 1, len(line.xy))]
        yield Candidate("trim", {line.id: vertices}, "Removes the small loop.", parameters={"loop_m": finding.measurements["loop_m"]})


def _smooth(scene: Scene, finding: Finding):
    line = finding.lines[0]
    for vertices, arcs, radius in smooth_arc(line, finding.data["span"]):
        yield Candidate("tangency", {line.id: vertices}, f"Rebuilds the arc with a radius of {radius:.3f} m so it meets both straights smoothly.",
                        parameters={"radius_m": round(radius, 4)}, arcs={line.id: arcs})


class _Shift:
    """A sideways shift along part of a road. It fades out on both sides and is zero at every anchor."""

    def __init__(self, scene: Scene, domain: Line, stations, moving: list[Line], fade: float | None = None):
        self.domain, self.stations = domain.geometry, np.asarray(stations, dtype=float)
        # Without a fade the shift ends where its own values end.
        self.influence = scene.settings.influence_m if fade is None else fade
        moving_ids = {line.id for line in moving}
        self.anchors = []
        for line in moving:
            held = [line.xy[index] for index in line.locked]
            held += [point for _, point in scene.drawing.ends(line) if any(other.id not in moving_ids for other in scene.drawing.joined(line, point, SAME_POINT_M * 2))]
            self.anchors += [self.domain.project(Point(point)) for point in held]
        self.anchors = sorted(set(self.anchors))
        first, last = self.stations[0], self.stations[-1]
        # A run that reaches the line's free end takes the end with it.
        self.start = first if first > STATION_STEP_M else -np.inf
        self.end = last if last < self.domain.length - STATION_STEP_M else np.inf

        # A long way back to the anchor keeps the angle small. A steep one would narrow the road.
        self.taper = max(MIN_TAPER_M, min(scene.settings.influence_m, (last - first) / 2))

    def weight(self, station: float) -> float:
        outside = max(self.start - station, station - self.end, 0.0)
        near = min((abs(station - anchor) / self.taper for anchor in self.anchors), default=1.0)
        fade = 1.0 if outside <= 0 else max(0.0, 1 - outside / self.influence) if self.influence else 0.0
        return fade * min(1.0, near)

    def breaks(self) -> list[float]:
        places = [self.start - self.influence, self.start, self.end, self.end + self.influence, *(anchor + sign * self.taper for anchor in self.anchors for sign in (1, -1))]
        return [place for place in places if np.isfinite(place) and 0 < place < self.domain.length and self.start - self.influence <= place <= self.end + self.influence]

    def move(self, line: Line, values) -> tuple[list, list[tuple[int, int]], float]:
        """New vertices of a line, its arcs, and how much of the shift is still missing in the middle of the run."""
        values = np.asarray(values, dtype=float)

        def amount(station: float) -> float:
            return float(np.interp(station, self.stations, values)) * self.weight(station)

        def field(point):
            station = self.domain.project(Point(point))
            return normal_at(self.domain, station) * amount(station)

        places = []
        # A shift that changes along the road needs a vertex at each station where it was measured.
        for station in [*self.breaks(), *(self.stations if np.ptp(values) > UNEVEN_M else ())]:
            point, normal = np.array(self.domain.interpolate(station).coords[0]), normal_at(self.domain, station)
            hit = LineString([point - normal * MAX_HALF_WIDTH_M, point + normal * MAX_HALF_WIDTH_M]).intersection(line.geometry)
            if not hit.is_empty:
                places.append(nearest_points(line.geometry, Point(nearest_points(Point(point), hit)[1]))[0].coords[0])
        vertices, arcs = displace(line, field, places)
        missing = float(np.median([abs(value - amount(station)) for station, value in zip(self.stations, values)]))
        return vertices, arcs, missing

    def candidate(self, strategy: str, moves: list[tuple[Line, object]], reason: str, evidence: str, residual: float = 0.0) -> Candidate:
        lines, arcs, missing = {}, {}, [0.0]
        for line, values in moves:
            lines[line.id], arcs[line.id], gap = self.move(line, values)
            missing.append(gap)
        largest = max(float(np.abs(values).max()) for _, values in moves)
        return Candidate(strategy, lines, reason, residual + max(missing), evidence, {
            "shift_m": round(largest, 4), "influence_m": self.influence, "fixed_anchors": len(self.anchors)}, arcs)


def _sides(sections) -> tuple[list[Line], list[Line]]:
    return tuple(list(dict.fromkeys(line for item in sections if (line := getattr(item, name)))) for name in ("left_line", "right_line"))


def _parallel(road, centre: Line, edge: Line, sign: int, start: float, end: float) -> list | None:
    """Rebuild part of an edge at half the verified width from the centreline. Corners are mitred, so the width holds on bends."""
    axis = centre.geometry
    ends = []
    for station in (start, end):
        point, normal = np.array(axis.interpolate(station).coords[0]), normal_at(axis, station)
        hit = LineString([point, point + normal * sign * MAX_HALF_WIDTH_M]).intersection(edge.geometry)
        if hit.is_empty:
            return None
        ends.append(edge.geometry.project(nearest_points(Point(point), hit)[1]))
    bends = turns(centre.xy)
    points = []
    for station, bend in [(start, 0.0), *((centre.stations[index], bends[index - 1]) for index in range(1, len(centre.xy) - 1) if start + 0.5 < centre.stations[index] < end - 0.5), (end, 0.0)]:
        half = road.verified_at(centre, station) / 2
        points.append(np.array(axis.interpolate(station).coords[0]) + _miter(centre, station, bend) * sign * half)
    if ends[0] > ends[1]:
        ends, points = ends[::-1], points[::-1]
    before = [index for index, station in enumerate(edge.stations) if station < ends[0] - CLEARANCE_M]
    after = [index for index, station in enumerate(edge.stations) if station > ends[1] + CLEARANCE_M]
    return [*before, *points, *after]


def _miter(centre: Line, station: float, bend: float) -> np.ndarray:
    """Normal of the centreline. At a bend it halves the turn and is longer, so both sides stay parallel."""
    if not bend:
        return normal_at(centre.geometry, station)
    index = int(np.abs(centre.stations - station).argmin())
    a, b = unit(centre.xy[index] - centre.xy[index - 1]), unit(centre.xy[index + 1] - centre.xy[index])
    return np.array((-(a + b)[1], (a + b)[0])) / (1 + float(a @ b))


def _restore_width(scene: Scene, finding: Finding):
    data, evidence = finding.data, finding.evidence
    left, right, (left_lines, right_lines) = data["left"], data["right"], _sides(data["sections"])
    centre, places = data["centre"], [item.station for item in data["sections"]]
    strategy = "weighted_deformation" if finding.measurements["case"] == "local_curve" else "align"
    single = data["case"] == "single_edge"
    left_only = np.abs(left).max() > np.abs(right).max()
    if finding.measurements["verified"]:
        rebuilt = [(lines[0], sign) for lines, sign, wanted in ((left_lines, 1, not single or left_only), (right_lines, -1, not single or not left_only)) if wanted and len(lines) == 1]
        lines = {line.id: _parallel(data["road"], centre, line, sign, *data["span"]) for line, sign in rebuilt}
        if lines and all(lines.values()):
            yield Candidate(strategy, lines, f"Rebuilds {'this edge' if len(lines) == 1 else 'both edges'} here at half the verified width from the centreline.", evidence=evidence,
                            parameters={"length_m": data["span"][1] - data["span"][0]})

    def made(moves, reason, residual=0.0):
        moves = [(line, values) for lines, values in moves for line in lines]
        return _Shift(scene, centre, places, [line for line, _ in moves], fade=STATION_STEP_M / 2).candidate(strategy, moves, reason, evidence, residual)

    error = left + right
    # The left edge lies on the positive side of the centreline, so a gap that is too large moves it back.
    if single:
        yield made([(left_lines, -error)] if left_only else [(right_lines, error)],
                   f"Moves only the {'left' if left_only else 'right'} edge. The other edge is in place.")
        return
    yield made([(left_lines, -left), (right_lines, right)], "Moves both edges to half the width from the centreline.")
    placement = float(np.median(np.abs(error))) / 2
    yield made([(left_lines, -error)], "Moves only the left edge.", placement)
    yield made([(right_lines, error)], "Moves only the right edge.", placement)


def _recentre(scene: Scene, finding: Finding):
    data = finding.data
    places = [item.station for item in data["sections"]]
    centre = data["centre"]
    yield _Shift(scene, centre, places, [centre]).candidate("align", [(centre, data["values"])], "Moves the centreline to the middle of its edges. The edges stay.", "geometry")
    edges = [line for side in _sides(data["sections"]) for line in side]
    yield _Shift(scene, centre, places, edges).candidate("paired_correction", [(line, -data["values"]) for line in edges], "Moves both edges to the centreline by the same distance.", "geometry")


def _filled(values, fallback) -> np.ndarray:
    """Values at every station. Gaps take the other side's value there, or the nearest known one."""
    known = [index for index, value in enumerate(values) if value is not None]
    merged = [value if value is not None else other for value, other in zip(values, fallback)]
    if len(known) == len(values):
        return np.array(values, dtype=float)
    places = [index for index, value in enumerate(merged) if value is not None]
    return np.interp(range(len(values)), places, [merged[index] for index in places])


def _to_reference(scene: Scene, finding: Finding):
    data, evidence = finding.data, finding.evidence
    if "point" in data:
        yield from _to_survey_point(scene, finding)
        return
    if "line" in data:
        line, places, values = data["line"], data["stations"], data["values"]
        yield from _translate([(line, data["normals"], values)], finding)
        yield _Shift(scene, line, places, [line]).candidate("align", [(line, values)], "Moves this part of the edge onto the reference.", evidence)
        return
    centre, sections = data["centre"], data["sections"]
    places = [item.station for item in sections]
    left, right = _filled(data["left"], data["right"]), _filled(data["right"], data["left"])
    left_lines, right_lines = _sides(sections)
    together = [*left_lines, *right_lines, centre]
    shift = (left + right) / 2
    residual = float(np.median(np.abs(left - right))) / 2
    yield from _translate([(line, [item.normal for item in sections], shift) for line in together], finding, residual)
    yield _Shift(scene, centre, places, together).candidate("paired_correction", [(line, shift) for line in together],
                                                            "Moves both edges and the centreline by the same distance, so the width does not change.", evidence, residual)
    if data["same"]:
        return
    for name, lines, offsets, values in (("left", left_lines, data["left"], left), ("right", right_lines, data["right"], right)):
        if lines and any(offset is not None and abs(offset) > scene.settings.placement_tolerance_m for offset in offsets):
            yield _Shift(scene, centre, places, lines).candidate("align", [(line, values) for line in lines], f"Moves only the {name} edge onto the reference.", evidence)


def _translate(moves, finding: Finding, residual: float = 0.0):
    """One movement for whole lines, when the reference shows the same offset all the way along."""
    if finding.type not in ("edge_displacement", "paired_displacement") or finding.measurements["share"] < 0.7:
        return
    normals, values = np.array(moves[0][1]), np.asarray(moves[0][2], dtype=float)
    vector = np.linalg.lstsq(normals, values, rcond=0.05)[0]
    residual += float(np.median(np.abs(normals @ vector - values)))
    lines, arcs = {}, {}
    for line, _, _ in moves:
        lines[line.id], arcs[line.id] = displace(line, lambda point: vector)
    yield Candidate("segment_translation", lines, "Moves the whole line in one direction. Its shape does not change.", residual, finding.evidence,
                    {"shift_m": round(float(hypot(*vector)), 4), "fixed_anchors": 0}, arcs)


def _to_survey_point(scene: Scene, finding: Finding):
    line, place = finding.data["line"], finding.data["point"]
    nearest = int(np.hypot(*(line.xy - place).T).argmin())
    if hypot(*(line.xy[nearest] - place)) <= scene.settings.max_displacement_m and nearest not in line.in_arc:
        yield Candidate("vertex_snap", {line.id: move_vertex(line, nearest, place)}, "Moves the nearest vertex onto the surveyed point.", evidence="verified")
    station = line.geometry.project(Point(place))
    foot = np.array(line.geometry.interpolate(station).coords[0])
    shift = _Shift(scene, line, [station], [line])
    shift.start = shift.end = station
    yield shift.candidate("weighted_deformation", [(line, [float((place - foot) @ normal_at(line.geometry, station))])],
                          "Moves the edge through the surveyed point and fades out on both sides.", "verified")


PROPOSE = {
    "disconnected_endpoint": _join, "near_miss": _touch, "overshoot": _trim, "undershoot": _extend, "duplicate_vertex": _drop_duplicates,
    "duplicate_segment": _drop_line, "redundant_vertices": _simplify, "coarse_curve": _densify, "vertex_outlier": _flatten, "vertex_cluster": _flatten,
    "sharp_corner": _fillet, "self_intersection": _untangle, "curve_discontinuity": _smooth, "width_deviation": _restore_width,
    "parallel_misalignment": _restore_width, "centreline_offset": _recentre, "paired_displacement": _to_reference,
    "edge_displacement": _to_reference, "reference_mismatch": _to_reference,
}


def propose(scene: Scene, finding: Finding) -> list[Candidate]:
    """Every correction worth checking. An empty list leaves the decision to the engineer."""
    build = PROPOSE.get(finding.type)
    return list(build(scene, finding)) if build else []
