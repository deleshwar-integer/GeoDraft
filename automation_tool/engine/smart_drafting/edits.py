"""Local edits to a line. Each returns vertices where an int keeps an original vertex exactly, and an array is new."""
from math import acos, atan2, ceil, cos, hypot, pi, sin, tan

import numpy as np
from shapely.geometry import Point

from engine.smart_drafting.model import Line, cross, distance_to_segment, turn_between, turns, unit

# Same sampling as the browser, so an arc drawn on either side looks the same.
ARC_TOLERANCE_M = 0.003
MAX_ARC_STEP = 2 * pi / 180
MAX_ARC_SAMPLES = 360
# A new vertex is not added this close to an existing one.
CLEARANCE_M = 0.05
ARC_FIT_M = 0.005


def sample_arc(centre, radius: float, start: float, sweep: float) -> list[np.ndarray]:
    step = min(MAX_ARC_STEP, 2 * acos(max(0.0, 1 - ARC_TOLERANCE_M / max(radius, ARC_TOLERANCE_M))))
    count = min(MAX_ARC_SAMPLES, max(8, ceil(abs(sweep) / step)))
    angles = start + sweep * np.arange(count + 1) / count
    return list(np.column_stack((centre[0] + radius * np.cos(angles), centre[1] + radius * np.sin(angles))))


def circle_through(a, b, c) -> tuple[np.ndarray, float] | None:
    """Centre and radius of the circle through three points, or None when they are in line."""
    (bx, by), (cx, cy) = np.subtract(b, a), np.subtract(c, a)
    size = 2 * (bx * cy - by * cx)
    if abs(size) < 1e-9 * max(1.0, bx * bx + by * by + cx * cx + cy * cy):
        return None
    b2, c2 = bx * bx + by * by, cx * cx + cy * cy
    offset = np.array(((cy * b2 - by * c2) / size, (bx * c2 - cx * b2) / size))
    return np.asarray(a, dtype=float) + offset, float(hypot(*offset))


def arc_of(points: np.ndarray) -> tuple[np.ndarray, float, float, float] | None:
    """Centre, radius, start angle and sweep of the arc through sampled points."""
    middle = points[len(points) // 2]
    circle = circle_through(points[0], middle, points[-1])
    if circle is None:
        return None
    centre, radius = circle
    start, half, end = (atan2(*(point - centre)[::-1]) for point in (points[0], middle, points[-1]))
    sign = 1 if cross(middle - points[0], points[-1] - middle) > 0 else -1
    sweep = sign * (((half - start) * sign) % (2 * pi) + ((end - half) * sign) % (2 * pi))
    return centre, radius, start, sweep


def displace(line: Line, field, breaks=()) -> tuple[list, list[tuple[int, int]]]:
    """Move each vertex by ``field(point)``. ``breaks`` are places on the line that need a vertex of their own.

    An arc stays an arc when the moved samples still lie on one circle.
    """
    cuts = []
    for point in breaks:
        station = line.geometry.project(Point(point))
        segment = int(np.clip(np.searchsorted(line.stations, station, side="right") - 1, 0, len(line.xy) - 2))
        if np.abs(line.stations - station).min() < CLEARANCE_M or any(a <= segment < b for a, b in line.arcs):
            continue
        cuts.append((segment, station, np.array(line.geometry.interpolate(station).coords[0])))
    cuts.sort(key=lambda cut: cut[1])
    moves = [np.asarray(field(point), dtype=float) for point in line.xy]
    vertices, position = [], {}
    for index, (point, move) in enumerate(zip(line.xy, moves)):
        position[index] = len(vertices)
        vertices.append(index if hypot(*move) < 1e-6 else point + move)
        for segment, _, place in cuts:
            if segment == index:
                move = np.asarray(field(place), dtype=float)
                # Without a vertex here the line outside the area would tilt, so it is added even when it does not move.
                vertices.append(place + move)
    arcs = []
    for a, b in line.arcs:
        if all(isinstance(vertices[position[index]], int) for index in range(a, b + 1)):
            continue
        moved = np.array([line.xy[index] + moves[index] for index in range(a, b + 1)])
        arc = arc_of(moved)
        if arc and np.abs(np.hypot(*(moved - arc[0]).T) - arc[1]).max() <= ARC_FIT_M:
            for index, point in zip(range(a + 1, b), moved[1:-1]):
                vertices[position[index]] = arc[0] + unit(point - arc[0]) * arc[1]
            arcs.append((position[a], position[b]))
    return vertices, arcs


def ramp(controls: list[tuple[float, float]]):
    """A value along a line that runs straight between the control stations and is zero outside them."""
    places, values = (np.array(items, dtype=float) for items in zip(*controls))
    return lambda station: float(np.interp(station, places, values)) if places[0] <= station <= places[-1] else 0.0


def move_vertex(line: Line, index: int, point) -> list:
    vertices: list = list(range(len(line.xy)))
    vertices[index] = np.asarray(point, dtype=float)
    if line.closed and index in (0, len(vertices) - 1):
        vertices[0] = vertices[-1] = vertices[index]
    return vertices


def end_ray(line: Line, end: int, reach: float) -> tuple[np.ndarray, np.ndarray]:
    """The last segment of a line carried on past its end."""
    inner = line.xy[1] if end == 0 else line.xy[-2]
    point = line.xy[end]
    return point, point + unit(point - inner) * reach


def trim_end(line: Line, end: int, station: float, point) -> list | None:
    """Cut the line at a station near one of its ends. ``point`` is the exact cutting position."""
    if end == 0:
        kept = [index for index, at in enumerate(line.stations) if at > station + 1e-6]
        cut_arc = any(a < kept[0] <= b for a, b in line.arcs) if kept else True
        return None if cut_arc else [np.asarray(point, dtype=float), *kept]
    kept = [index for index, at in enumerate(line.stations) if at < station - 1e-6]
    cut_arc = any(a <= kept[-1] < b for a, b in line.arcs) if kept else True
    return None if cut_arc else [*kept, np.asarray(point, dtype=float)]


def line_crossing(p, u, q, v) -> np.ndarray | None:
    """Where two infinite lines cross. ``u`` and ``v`` are unit directions."""
    size = cross(u, v)
    return None if abs(size) < 1e-6 else np.asarray(p) + u * cross(np.subtract(q, p), v) / size


def fillet_between(a, corner, b, radius: float) -> tuple[list[np.ndarray], float] | None:
    """Tangent arc between the lines a-corner and corner-b, and how far each side is cut back."""
    u, v = unit(corner - a), unit(b - corner)
    turn = turn_between(u, v)
    if not 1e-4 < abs(turn) < pi - 1e-3:
        return None
    cut = radius * tan(abs(turn) / 2)
    if cut > min(hypot(*(corner - a)), hypot(*(b - corner))) - 1e-6:
        return None
    sign = 1 if turn > 0 else -1
    start = corner - u * cut
    centre = start + np.array((-u[1], u[0])) * radius * sign
    return sample_arc(centre, radius, atan2(*(start - centre)[::-1]), turn), cut


def fillet_vertex(line: Line, index: int, radius: float) -> tuple[list, list[tuple[int, int]]] | None:
    count = len(line.xy)
    if not 0 < index < count - 1 or index in line.in_arc:
        return None
    made = fillet_between(line.xy[index - 1], line.xy[index], line.xy[index + 1], radius)
    if made is None:
        return None
    return [*range(index), *made[0], *range(index + 1, count)], [(index, index + len(made[0]) - 1)]


def smooth_arc(line: Line, span: tuple[int, int]) -> list[tuple[list, list[tuple[int, int]], float]]:
    """Versions of an arc that meet both neighbouring straights smoothly: same radius, or same first or last point."""
    a, b = span
    if a == 0 or b == len(line.xy) - 1 or any(a == other[1] or b == other[0] for other in line.arcs):
        return []
    before, after = line.xy[a - 1], line.xy[b + 1]
    u, v = unit(line.xy[a] - before), unit(after - line.xy[b])
    corner = line_crossing(line.xy[a], u, line.xy[b], v)
    arc = arc_of(line.xy[a:b + 1])
    if corner is None or arc is None or (corner - before) @ u <= 0 or (after - corner) @ v <= 0:
        return []
    half = abs(turn_between(u, v)) / 2
    if not 1e-4 < half < pi / 2 - 1e-3:
        return []
    found = []
    for radius in (arc[1], hypot(*(corner - line.xy[a])) / tan(half), hypot(*(corner - line.xy[b])) / tan(half)):
        made = fillet_between(before, corner, after, radius)
        if made:
            found.append(([*range(a), *made[0], *range(b + 1, len(line.xy))], [(a, a + len(made[0]) - 1)], radius))
    return found


def arc_breaks(line: Line, span: tuple[int, int]) -> tuple[float, float]:
    """Angle between an arc and the straight on each side of it, in radians. Zero where the line ends."""
    a, b = span
    arc = arc_of(line.xy[a:b + 1])
    if arc is None:
        return 0.0, 0.0
    centre, _, _, sweep = arc
    sign = 1 if sweep > 0 else -1

    def gap(point, outer, leaving):
        radial = unit(point - centre)
        tangent = np.array((-radial[1], radial[0])) * sign
        straight = unit(outer - point) if leaving else unit(point - outer)
        return abs(turn_between(tangent, straight))

    return (gap(line.xy[a], line.xy[a - 1], False) if a else 0.0,
            gap(line.xy[b], line.xy[b + 1], True) if b < len(line.xy) - 1 else 0.0)


def simplify_indices(line: Line, tolerance: float, keep) -> list[int]:
    """Vertices to keep so that no removed vertex was further than ``tolerance`` from the result (Douglas-Peucker)."""
    fixed = sorted({0, len(line.xy) - 1, *keep, *line.in_arc})
    result = set(fixed)
    stack = list(zip(fixed, fixed[1:]))
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        gaps = [distance_to_segment(line.xy[index], line.xy[a], line.xy[b]) for index in range(a + 1, b)]
        worst = int(np.argmax(gaps))
        if gaps[worst] > tolerance:
            middle = a + 1 + worst
            result.add(middle)
            stack += [(a, middle), (middle, b)]
    return sorted(result)


def densify(line: Line, first: int, last: int, gap: float) -> list:
    """Add vertices on the curve through the ones between ``first`` and ``last``. Every original vertex stays."""
    vertices: list = []
    angles = turns(line.xy)
    for index in range(len(line.xy)):
        vertices.append(index)
        if not first <= index < last:
            continue
        a, b = line.xy[index], line.xy[index + 1]
        # A segment of a smooth curve bends as much as the line turns, on average, at its two ends.
        ends = [angles[at - 1] for at in (index, index + 1) if 0 < at < len(line.xy) - 1]
        bulge = hypot(*(b - a)) / 2 * tan(sum(ends) / len(ends) / 4)
        if abs(bulge) < gap / 4:
            continue
        pieces = min(32, max(2, ceil((abs(bulge) / (gap / 4)) ** 0.5)))
        along = b - a
        side = unit((along[1], -along[0]))
        arc = circle_through(a, (a + b) / 2 + side * bulge, b)
        if arc is None:
            continue
        points = arc_of(np.array([a, (a + b) / 2 + side * bulge, b]))
        centre, radius, start, sweep = points
        vertices += [centre + radius * np.array((cos(start + sweep * k / pieces), sin(start + sweep * k / pieces))) for k in range(1, pieces)]
    return vertices


# A longer deviation is a bend in the road and not a few vertices out of place.
LONGEST_BUMP_M = 60.0


def bumps(line: Line, outlier_m: float, longest: int = 6) -> list[tuple[int, int, float]]:
    """Short runs of vertices that leave the line and come back to it: first vertex, last vertex, how far out.

    The line on both sides must point along the gap, so a real bend or curve is not reported.
    """
    xy, found, index = line.xy, [], 1
    while index < len(xy) - 1:
        best = None
        for last in range(index, min(index + longest, len(xy) - 1)):
            before, after = xy[index - 1], xy[last + 1]
            base = after - before
            if not 1e-6 < hypot(*base) <= LONGEST_BUMP_M or any(k in line.in_arc for k in range(index - 1, last + 2)):
                break
            u = unit(base)
            gaps = [(point - before) @ np.array((-u[1], u[0])) for point in xy[index:last + 1]]
            far = float(max(gaps, key=abs))
            if abs(far) < outlier_m or min(abs(gap) for gap in gaps) < outlier_m / 2 or len({gap > 0 for gap in gaps}) > 1:
                continue
            outer = [unit(before - xy[index - 2])] if index >= 2 else []
            outer += [unit(xy[last + 2] - after)] if last + 2 < len(xy) else []
            rise = abs(far) / max(hypot(*base) / 2, 1e-6)
            # The bump must be much sharper than any bend that the line has outside it.
            if len(outer) == 2 and all(abs(turn_between(u, v)) < min(0.1, rise / 2) for v in outer):
                best = (index, last, far)
                break
        if best:
            found.append(best)
            index = best[1] + 2
        else:
            index += 1
    return found


def coarse_runs(line: Line, gap: float, corner: float) -> list[tuple[int, int, float]]:
    """Runs where a curve is drawn with so few vertices that its chords leave it by more than ``gap``."""
    if len(line.xy) < 5:
        return []
    angles = turns(line.xy)
    found, start = [], None
    for index in range(len(angles) + 1):
        angle = angles[index] if index < len(angles) else 0.0
        bends = 0.02 < abs(angle) < corner and index + 1 not in line.in_arc
        if start is not None and (not bends or (angle > 0) != (angles[start] > 0)):
            if index - start >= 3:
                lengths = np.diff(line.stations)[start + 1:index]
                sagitta = [length / 2 * tan((abs(a) + abs(b)) / 8) for length, a, b in zip(lengths, angles[start:], angles[start + 1:index])]
                if max(sagitta) > gap:
                    found.append((start + 1, index, float(max(sagitta))))
            start = None
        if start is None and bends:
            start = index
    return found
