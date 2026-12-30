"""Findings about whole roads: width, placement between the edges, and agreement with a reference.

Everything is measured on cross-sections square to the centreline. Vertices of two edges are never matched by number.
"""
from math import pi, radians

import numpy as np
from shapely import STRtree
from shapely.geometry import LineString, Point
from shapely.ops import nearest_points

from engine.smart_drafting.conditions import Finding, Scene
from engine.smart_drafting.model import EDGE_KIND, Line, turn_between, turns
from engine.smart_drafting.roads import Road, Section, cross_sections, normal_at, runs, stations

PARALLEL_RAD = radians(12)
MIN_RUN_M = 10.0
# Within this distance of a crossing road, plus half the width, an edge may open for the junction.
JUNCTION_CLEARANCE_M = 10.0
# Two curbs count as moved by the same amount when they differ by less than this.
SAME_SHIFT_M = 0.05


def _direction(line: LineString, point) -> np.ndarray:
    x, y = normal_at(line, line.project(Point(point)))
    return np.array((y, -x))


def _between_lines(a, b) -> float:
    """Angle between two directions, ignoring which way each one points."""
    angle = abs(turn_between(a, b))
    return min(angle, pi - angle)


def _along_road(section: Section) -> bool:
    """Both edges run along the road here, so their distance is a width and not the mouth of a side street."""
    along = np.array((section.normal[1], -section.normal[0]))
    return (section.width is not None and not section.at_bend
            and _between_lines(along, section.left_along) <= PARALLEL_RAD and _between_lines(along, section.right_along) <= PARALLEL_RAD)


def _in_junction(scene: Scene, road: Road, centre: Line, sections: list[Section], width: float) -> list[bool]:
    others = [line.geometry for line in scene.drawing.near(centre.geometry, 1.0)
              if line.layer == centre.layer and line.road_key != road.key and line.level == centre.level]
    return [any(other.distance(Point(item.point)) < width / 2 + JUNCTION_CLEARANCE_M for other in others) for item in sections]


def _edges_of(sections) -> tuple[Line, ...]:
    return tuple(dict.fromkeys(line for item in sections for line in (item.left_line, item.right_line) if line))


def find_widths(scene: Scene):
    for road in scene.roads:
        for centre in road.centres:
            sections = cross_sections(centre, road.edges)
            steady = [_along_road(item) for item in sections]
            widths = [item.width for item, ok in zip(sections, steady) if ok]
            if not widths:
                continue
            median = float(np.median(widths))
            wrong = yield from _wrong_width(scene, road, centre, sections, steady, median)
            # A road does not have to lie in the middle of its right of way, so only its own edges are compared.
            if road.kind != "ROW":
                yield from _off_centre(scene, road, centre, sections, steady, wrong, median)


def _wrong_width(scene: Scene, road: Road, centre: Line, sections, steady, median: float):
    """Report runs with a wrong width and return which sections they cover."""
    limits = scene.settings
    targets = [road.verified_at(centre, item.station) for item in sections]
    verified = any(target is not None for target in targets)
    goals = [median if target is None else target for target in targets]
    limit = limits.width_tolerance_m if verified else max(3 * limits.width_tolerance_m, limits.placement_tolerance_m)
    # A much larger difference is an opening or another edge, not a width to correct.
    wrong = [ok and limit < abs(item.width - goal) < max(2 * limits.max_displacement_m, goal / 2) for item, ok, goal in zip(sections, steady, goals)]
    junction = _in_junction(scene, road, centre, sections, median)
    for first, last in runs(wrong):
        length = sections[last].station - sections[first].station
        if not verified and length < MIN_RUN_M:
            continue
        picked = [index for index in range(first, last + 1) if wrong[index]]
        chosen = [sections[index] for index in picked]
        left = np.array([sections[index].left - goals[index] / 2 for index in picked])
        right = np.array([sections[index].right - goals[index] / 2 for index in picked])
        error = left + right
        worst = float(error[np.abs(error).argmax()])
        small = max(limits.width_tolerance_m, abs(worst) * 0.15)
        case = "single_edge" if min(np.abs(left).max(), np.abs(right).max()) <= small else "both_edges"
        bend = float(np.abs(turns(np.array([item.point for item in sections[first:last + 1]]))).sum()) if last - first > 1 else 0.0
        width, goal = float(np.median([item.width for item in chosen])), float(np.median([goals[index] for index in picked]))
        measurements = {"width_m": width, "expected_width_m": goal, "verified": verified, "error_m": worst, "length_m": length,
                        "case": "local_curve" if bend > radians(5) and length < 60 else case}
        data = {"road": road, "centre": centre, "sections": chosen, "left": left, "right": right, "case": case,
                # One section more on each side, where the width is still right.
                "span": (sections[max(first - 1, 0)].station, sections[min(last + 1, len(sections) - 1)].station)}
        text = f"{road.name} is {width:.3f} m wide here. The {'verified' if verified else 'usual'} width is {goal:.3f} m."
        if sum(junction[index] for index in picked) * 2 >= len(picked):
            kind, severity = "junction_geometry", "medium"
        elif verified:
            kind, severity = "width_deviation", "high"
        else:
            kind, severity = "parallel_misalignment", "medium"
        yield Finding(kind, severity, text, (*_edges_of(chosen), centre), sections[(first + last) // 2].point, {}, measurements,
                      "verified" if verified else "geometry", data)
    return wrong


def _off_centre(scene: Scene, road: Road, centre: Line, sections, steady, wrong, median: float):
    limits = scene.settings
    offsets = [(item.left - item.right) / 2 if ok else 0.0 for item, ok in zip(sections, steady)]
    off = [not bad and limits.placement_tolerance_m < abs(offset) < 2 * limits.max_displacement_m for bad, offset in zip(wrong, offsets)]
    for first, last in runs(off):
        length = sections[last].station - sections[first].station
        if length < MIN_RUN_M:
            continue
        picked = [index for index in range(first, last + 1) if off[index]]
        chosen, values = [sections[index] for index in picked], np.array([offsets[index] for index in picked])
        yield Finding("centreline_offset", "medium", f"The centreline of {road.name} is {np.abs(values).max():.3f} m away from the middle of its edges.",
                      (centre, *_edges_of(chosen)), sections[(first + last) // 2].point, {},
                      {"offset_m": float(np.median(values)), "length_m": length, "width_m": median, "verified": bool(road.widths)},
                      data={"road": road, "centre": centre, "sections": chosen, "values": values})


class Reference:
    """Lines of one source, ready for distance checks in the work frame."""

    def __init__(self, scene: Scene, source):
        self.source = source
        items = [(LineString(scene.drawing.frame.to_local(item["points"])), str(item.get("road_id") or "").lower())
                 for item in source.lines if len(item["points"]) > 1]
        self.items = [item for item in items if item[0].length > 0]
        self.tree = STRtree([line for line, _ in self.items])

    def offset(self, point, normal, reach: float, road_key: str = "") -> float | None:
        """How far the reference is from a point, measured along ``normal``."""
        ray = LineString([point - normal * reach, point + normal * reach])
        along, best = np.array((normal[1], -normal[0])), None
        for index in self.tree.query(ray, predicate="intersects"):
            line, key = self.items[index]
            if key and road_key and key != road_key:
                continue
            hit = np.array(nearest_points(Point(point), ray.intersection(line))[1].coords[0])
            gap = float((hit - point) @ normal)
            if _between_lines(along, _direction(line, hit)) < PARALLEL_RAD and (best is None or abs(gap) < abs(best)):
                best = gap
        return best


def _comparable(line: Line) -> bool:
    """A curb reference says nothing about a right-of-way line."""
    return line.editable and (line.layer == "observed_road_edges" or line.layer in EDGE_KIND and line.layer != "plat_row_edges")


def find_references(scene: Scene):
    reach = scene.settings.max_displacement_m * 1.25
    for source in scene.sources:
        yield from _quality(source)
        if source.grade == "rejected":
            continue
        reference, covered = Reference(scene, source), set()
        if reference.items:
            for road in scene.roads:
                for centre in road.centres if road.kind != "ROW" else ():
                    yield from _road_offsets(scene, reference, road, centre, reach, covered)
            for line in scene.drawing.lines:
                if _comparable(line) and line.id not in covered:
                    yield from _line_offsets(scene, reference, line, reach)
        if source.grade == "verified":
            yield from _survey_points(scene, source)


def _quality(source):
    quality = source.quality
    visible = quality.get("edge_visibility")
    hidden = [name for name in ("shadow", "vegetation") if (quality.get(f"{name}_fraction") or 0) > 0.3]
    if hidden or (visible is not None and visible < 0.5):
        text = " ".join(reason for reason in quality["reasons"] if "visible" in reason or "covers" in reason and "corridor" in reason)
        yield Finding("occluded_evidence", "low", f"{source.name}: {text}", evidence=source.grade, measurements={"edge_visibility": visible, "hidden_by": hidden})
    if source.grade in ("weak", "rejected"):
        yield Finding("low_quality_reference", "low", f"{source.name} cannot place geometry by itself. {' '.join(quality['reasons'])}", evidence=source.grade,
                      measurements={key: quality.get(key) for key in ("resolution_m", "horizontal_accuracy_m", "age_years")})


def _median(values) -> float | None:
    known = [value for value in values if value is not None]
    return float(np.median(known)) if known else None


def _spread(values) -> float:
    known = np.array([value for value in values if value is not None])
    return float(1.4826 * np.median(np.abs(known - np.median(known)))) if len(known) else 0.0


def _unreliable(source, spread: float, shift: float) -> bool:
    return source.grade == "weak" or spread > max(0.3, abs(shift) / 2)


def _road_offsets(scene: Scene, reference: Reference, road: Road, centre: Line, reach: float, covered: set):
    """Compare both edges of a road with a reference at the same stations, so a shift and a width change look different."""
    limits, source = scene.settings, reference.source
    sections = cross_sections(centre, road.edges)
    left = [None if item.left is None else reference.offset(item.point + item.normal * item.left, item.normal, reach, road.key) for item in sections]
    right = [None if item.right is None else reference.offset(item.point - item.normal * item.right, item.normal, reach, road.key) for item in sections]
    seen = [a is not None or b is not None for a, b in zip(left, right)]
    if sum(seen) < 3:
        return
    covered.update(line.id for item, flag in zip(sections, seen) if flag for line in _edges_of([item]))
    off = [max(abs(a or 0.0), abs(b or 0.0)) > limits.placement_tolerance_m for a, b in zip(left, right)]
    for first, last in runs(off, 2):
        length = sections[last].station - sections[first].station
        if length < MIN_RUN_M:
            continue
        picked = [index for index in range(first, last + 1) if off[index]]
        lefts, rights = [left[index] for index in picked], [right[index] for index in picked]
        sides = _median(lefts), _median(rights)
        shift = max((side for side in sides if side is not None), key=abs)
        spread = max(_spread(lefts), _spread(rights))
        both = [a - b for a, b in zip(lefts, rights) if a is not None and b is not None]
        same = len(both) >= 3 and abs(np.median(both)) <= max(limits.width_tolerance_m, SAME_SHIFT_M)
        chosen = [sections[index] for index in picked]
        measurements = {"left_offset_m": sides[0], "right_offset_m": sides[1], "spread_m": spread, "length_m": length,
                        "share": length / max(centre.geometry.length, 1e-9), "source": source.name,
                        "verified_width_m": road.verified_at(centre, (sections[first].station + sections[last].station) / 2)}
        data = {"road": road, "centre": centre, "sections": chosen, "left": lefts, "right": rights, "same": same}
        if _unreliable(source, spread, shift):
            kind, severity = "uncertain_reference", "low"
            text = f"{source.name} shows an edge of {road.name} {abs(shift):.3f} m away, but it is not reliable enough to move the edge."
        elif same:
            kind, severity = "paired_displacement", "high"
            text = f"Both edges of {road.name} are {abs(shift):.3f} m away from {source.name}. The width agrees."
        else:
            kind, severity = "edge_displacement" if measurements["share"] > 0.85 and spread < 0.1 else "reference_mismatch", "high"
            text = f"An edge of {road.name} is {abs(shift):.3f} m away from {source.name}."
        yield Finding(kind, severity, text, (*_edges_of(chosen), centre), sections[(first + last) // 2].point, {}, measurements,
                      "weak" if kind == "uncertain_reference" else source.grade, data)


def _line_offsets(scene: Scene, reference: Reference, line: Line, reach: float):
    """An edge without a centreline is compared by itself."""
    limits, source = scene.settings, reference.source
    places = stations(line.geometry)
    points = [np.array(line.geometry.interpolate(station).coords[0]) for station in places]
    normals = [normal_at(line.geometry, station) for station in places]
    offsets = [reference.offset(point, normal, reach, line.road_key) for point, normal in zip(points, normals)]
    off = [offset is not None and abs(offset) > limits.placement_tolerance_m for offset in offsets]
    for first, last in runs(off, 2):
        length = float(places[last] - places[first])
        if length < MIN_RUN_M:
            continue
        picked = [index for index in range(first, last + 1) if off[index]]
        values = np.array([offsets[index] for index in picked])
        shift, spread = float(np.median(values)), _spread(values)
        measurements = {"offset_m": shift, "spread_m": spread, "length_m": length, "share": length / line.geometry.length, "source": source.name}
        data = {"line": line, "stations": places[picked], "normals": [normals[index] for index in picked], "values": values}
        if _unreliable(source, spread, shift):
            kind, severity, evidence = "uncertain_reference", "low", "weak"
            text = f"{source.name} shows this edge {abs(shift):.3f} m away, but it is not reliable enough to move the edge."
        else:
            kind, severity, evidence = "edge_displacement" if measurements["share"] > 0.7 and spread < 0.1 else "reference_mismatch", "high", source.grade
            text = f"This edge is {abs(shift):.3f} m away from {source.name}."
        yield Finding(kind, severity, text, (line,), points[(first + last) // 2], {}, measurements, evidence, data)


def _survey_points(scene: Scene, source):
    """Surveyed positions on a curb that the drawn curb misses."""
    if not source.points:
        return
    for item, place in zip(source.points, scene.drawing.frame.to_local([item["at"] for item in source.points])):
        near = [(line.geometry.distance(Point(place)), line.id, line) for line in scene.drawing.near(Point(place), scene.settings.max_displacement_m) if _comparable(line)]
        if not near:
            continue
        gap, _, line = min(near, key=lambda entry: entry[:2])
        if gap > scene.settings.placement_tolerance_m:
            yield Finding("reference_mismatch", "high", f"This edge misses the surveyed point {item['label']} by {gap:.3f} m.", (line,), place, {},
                          {"offset_m": gap, "source": source.name}, "verified", {"line": line, "point": place})
