"""Checks every proposed correction must pass, and what it does to the drawing. Mirrors the browser's rules."""
from dataclasses import dataclass, field

import numpy as np
import shapely
from shapely.geometry import LineString, Point

from engine.smart_drafting.model import SAME_POINT_M, Drawing, Line, cross, make_line, unit
from engine.smart_drafting.roads import MAX_HALF_WIDTH_M, Road, cross_sections
from engine.smart_drafting.settings import Settings

CHECK_STEP_M = 2.0
END_REACH_M = 50.0


@dataclass(eq=False)
class Candidate:
    """One possible correction. ``lines`` maps a line id to its new vertices, or to None when the line goes.

    A vertex given as an int keeps that vertex of the original line exactly. An array is a new position.
    """
    strategy: str
    lines: dict[str, list | None]
    reason: str
    residual_m: float = 0.0
    evidence: str = "geometry"
    parameters: dict = field(default_factory=dict)
    arcs: dict[str, list[tuple[int, int]]] = field(default_factory=dict)
    metrics: dict = field(default_factory=dict)
    violations: list[str] = field(default_factory=list)
    changed: dict[str, Line | None] = field(default_factory=dict)

    @property
    def valid(self) -> bool:
        return not self.violations


def rebuild(drawing: Drawing, line: Line, vertices: list, arcs=()) -> Line:
    """The line with its new vertices. Kept vertices and kept arcs stay exactly as they were stored."""
    places = [vertex for vertex in vertices if not isinstance(vertex, int)]
    fresh = iter(drawing.frame.to_lonlat(np.array(places)).tolist() if places else [])
    points = [line.lonlat[vertex] if isinstance(vertex, int) else tuple(next(fresh)) for vertex in vertices]
    position = {vertex: index for index, vertex in enumerate(vertices) if isinstance(vertex, int)}
    kept = [(position[a], position[b]) for a, b in line.arcs
            if all(index in position for index in range(a, b + 1)) and position[b] - position[a] == b - a]
    properties = {key: value for key, value in line.properties.items() if key != "corner_fit_arcs"}
    spans = sorted({*kept, *arcs})
    if spans:
        properties["corner_fit_arcs"] = [[list(point) for point in points[a:b + 1]] for a, b in spans]
    return make_line(drawing.frame, line.id, line.layer, points, properties)


def _carried_on(xy: np.ndarray) -> LineString:
    """The line with both ends carried on straight, so that trimming or extending it counts as no sideways move."""
    return LineString([xy[0] + unit(xy[0] - xy[1]) * END_REACH_M, *xy, xy[-1] + unit(xy[-1] - xy[-2]) * END_REACH_M])


def displacement(before: Line, after: Line) -> float:
    """How far the line moved sideways: vertex by vertex when the count is unchanged, else the gap between both lines."""
    old, new = (line.geometry if line.closed else _carried_on(line.xy) for line in (before, after))
    gaps = max(float(shapely.distance(new, shapely.points(before.xy)).max()), float(shapely.distance(old, shapely.points(after.xy)).max()))
    if len(before.xy) != len(after.xy):
        return gaps
    steps = after.xy - before.xy
    moved = np.hypot(*steps.T)
    if not before.closed:
        # A line end that only slides along its own direction was trimmed or extended, not displaced.
        for end, inner in ((0, 1), (-1, -2)):
            moved[end] = abs(cross(steps[end], unit(before.xy[end] - before.xy[inner])))
    return min(float(moved.max()), gaps)


def _end_change(before: Line, after: Line) -> float:
    """How far a line end moved."""
    return 0.0 if before.closed or after.closed else float(max(np.hypot(*(after.xy[end] - before.xy[end])) for end in (0, -1)))


def _changed_area(before: Line, after: Line | None):
    """Box around the changed part of a line, with the untouched vertex on each side."""
    if after is None:
        return before.geometry.bounds
    kept, boxes = set(before.lonlat) & set(after.lonlat), []
    for line in (before, after):
        changed = [index for index, point in enumerate(line.lonlat) if point not in kept]
        near = sorted({min(max(index + step, 0), len(line.xy) - 1) for index in changed for step in (-1, 0, 1)})
        if near:
            boxes += [line.xy[near].min(axis=0), line.xy[near].max(axis=0)]
    # Removing an exact repeat changes no position, so there is nothing to measure.
    return None if not boxes else (*np.min(boxes, axis=0), *np.max(boxes, axis=0))


def _width_change(road: Road, drawing: Drawing, changed: dict[str, Line | None], settings: Settings) -> tuple[float, str | None]:
    """Largest change in width, and what is wrong with it when the width was measured in the field."""
    areas = [area for line in (*road.edges, *road.centres) if line.id in changed and (area := _changed_area(line, changed[line.id]))]
    if not areas:
        return 0.0, None
    boxes = np.array(areas)
    low, high = boxes[:, :2].min(axis=0) - MAX_HALF_WIDTH_M, boxes[:, 2:].max(axis=0) + MAX_HALF_WIDTH_M
    worst, problem = 0.0, None
    after = [line for line in (changed.get(line.id, line) for line in road.edges) if line is not None]
    for centre in road.centres:
        before = [section for section in road.sections_before(centre, CHECK_STEP_M) if (section.point >= low).all() and (section.point <= high).all()]
        new_centre = changed.get(centre.id, centre) or centre
        # A moved centreline is measured on its own line, so its sections stay square to the road.
        scale = new_centre.geometry.length / max(centre.geometry.length, 1e-9)
        for old, new in zip(before, cross_sections(new_centre, after, [section.station * scale for section in before])):
            if old.width is None or new.width is None or old.at_bend or new.at_bend:
                continue
            change = abs(new.width - old.width)
            worst = max(worst, change)
            if change <= settings.width_tolerance_m / 2:
                continue
            target = road.verified_at(centre, old.station)
            if target is None:
                continue
            off = abs(new.width - target)
            if off > settings.width_tolerance_m / 2 and off >= abs(old.width - target):
                problem = f"It would change the verified {target:.3f} m width of {road.name} to {new.width:.3f} m."
    return worst, problem


def check(candidate: Candidate, drawing: Drawing, roads: list[Road], settings: Settings, boundary=None) -> Candidate:
    """Measure a candidate and list every mandatory rule it breaks."""
    problems: list[str] = []
    moved = end_moved = vertices = 0
    kept_anchors = total_anchors = 0
    ends_before = ends_after = 0
    for line_id, proposal in candidate.lines.items():
        line = drawing.by_id[line_id]
        after = rebuild(drawing, line, proposal, candidate.arcs.get(line_id, ())) if proposal is not None else None
        candidate.changed[line_id] = after
    after_points = {point for line in candidate.changed.values() if line for point in line.lonlat}
    for line_id, after in candidate.changed.items():
        line = drawing.by_id[line_id]
        total_anchors += len(line.locked)
        kept = sum(line.lonlat[index] in after_points for index in line.locked)
        kept_anchors += kept
        if kept < len(line.locked):
            problems.append("It would move a locked vertex.")
        if after is None:
            vertices += len(line.lonlat)
            continue
        before_set, after_set = set(line.lonlat), set(after.lonlat)
        vertices += max(len(before_set - after_set), len(after_set - before_set))
        moved, end_moved = max(moved, displacement(line, after)), max(end_moved, _end_change(line, after))
        if len(after.arcs) < len(line.arcs):
            problems.append("A true arc would turn into straight pieces.")
        if not after.geometry.is_simple and line.geometry.is_simple:
            problems.append("The line would cross itself.")
        if len(after.xy) < 2 or after.geometry.length < SAME_POINT_M:
            problems.append("The line would have no length.")
        for _, end in drawing.ends(line):
            ends_before += bool(drawing.joined(line, end))
        for end in (() if after.closed else (after.xy[0], after.xy[-1])):
            near = Point(end)
            others = [candidate.changed.get(other.id, other) for other in drawing.near(near, 5.0) if other.id != line_id and other.group == line.group]
            ends_after += any(other is not None and other.geometry.distance(near) <= SAME_POINT_M * 2 for other in others)
        if boundary is not None and line.layer != "boundary" and boundary.covers(line.geometry) and not boundary.covers(after.geometry):
            problems.append("The line would leave the DA boundary.")
    if ends_after < ends_before:
        problems.append("A joined line end would come apart.")
    width_change = 0.0
    for road in roads:
        if any(line.id in candidate.lines for line in (*road.edges, *road.centres)):
            change, problem = _width_change(road, drawing, candidate.changed, settings)
            width_change = max(width_change, change)
            if problem:
                problems.append(problem)
    # Rounding a corner cuts it back as far as the radius needs, so the limit for sideways moves does not fit.
    if moved > settings.max_displacement_m + 1e-6 and candidate.strategy != "fillet":
        problems.append(f"It would move the line by {moved:.3f} m. The limit is {settings.max_displacement_m:.3f} m.")
    if end_moved > max(settings.overshoot_m, settings.max_displacement_m) + 1e-6:
        problems.append(f"It would move a line end by {end_moved:.3f} m. The limit is {settings.overshoot_m:.3f} m.")
    candidate.violations = list(dict.fromkeys(problems))
    candidate.metrics = {
        "residual_m": round(candidate.residual_m, 4), "max_displacement_m": round(moved, 4), "end_move_m": round(end_moved, 4), "width_change_m": round(width_change, 4),
        "vertices_changed": vertices, "anchors_total": total_anchors, "anchors_kept": kept_anchors,
        "joined_ends_before": ends_before, "joined_ends_after": ends_after,
        "length_before_m": round(sum(drawing.by_id[line_id].geometry.length for line_id in candidate.lines), 3),
        "length_after_m": round(sum(line.geometry.length for line in candidate.changed.values() if line), 3),
    }
    return candidate


# Evidence in the order it is trusted. Geometry means the drawing itself decides, with no outside reference.
EVIDENCE_RANK = {"verified": 0, "geometry": 1, "usable": 2, "weak": 3}


def choose(candidates: list[Candidate], settings: Settings) -> Candidate | None:
    """The valid candidate that fixes the problem with the least change. None means: keep the original geometry."""
    valid = [item for item in candidates if item.valid]
    return min(valid, key=lambda item: (
        item.residual_m > settings.placement_tolerance_m, EVIDENCE_RANK.get(item.evidence, 9), round(item.metrics["width_change_m"], 2),
        round(item.metrics["max_displacement_m"], 3), item.metrics["vertices_changed"], item.strategy,
    ), default=None)


