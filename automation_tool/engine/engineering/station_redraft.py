"""Rebuild a road from cross-sections measured along its saved alignment."""
from bisect import bisect_left
from collections import defaultdict
from math import ceil, cos, isfinite, pi, sin, sqrt

from ezdxf.math import Vec2
from numpy import interp
from pyproj import Transformer
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from engine.boundary.core import is_lonlat
from engine.roads.curve_review import calculate_xy_curve
from engine.roads.processor import _parts
from engine.roads.geometry import RoadGeometry, build_road, line_parts


def validate_station(entry):
    if not isinstance(entry, dict) or not is_lonlat(entry.get("point")):
        raise ValueError("Each checkpoint needs a valid saved location.")
    road = entry.get("road")
    if not isinstance(road, str) or not road:
        raise ValueError("Each checkpoint must belong to a saved road.")
    width, offset, radius = (entry.get(key) for key in ("width_m", "offset_m", "radius_m"))
    values = (width, offset) if radius is None else (width, offset, radius)
    if any(type(value) not in (float, int) or not isfinite(value) for value in values):
        raise ValueError("Enter finite width, offset and radius values.")
    if not 0.5 <= width <= 60 or abs(offset) > 30 or (radius is not None and not 0.5 <= radius <= 500):
        raise ValueError("Use width 0.5?60 m, center offset within ?30 m and radius 0.5?500 m.")


    span, side = entry.get("span_m"), entry.get("bend_side")
    if span is not None and (radius is None or type(span) not in (int, float)
                             or not isfinite(span) or not 0.5 <= span < 2 * radius
                             or side not in ("left", "right")):
        raise ValueError("Enter a bend side and a positive chord span shorter than twice the radius.")


def _curve_samples(a, b, c, radius=None):
    center, r, start, sweep = calculate_xy_curve((a, b, c), radius)
    step = min(pi / 36, 2 * (0.02 / r)**0.5)
    count = max(4, ceil(sweep / step))
    coords = [Vec2(center.x + r * cos(start + sweep*i/count),
                   center.y + r * sin(start + sweep*i/count)) for i in range(count + 1)]
    if (coords[-1] - Vec2(a)).magnitude < (coords[0] - Vec2(a)).magnitude:
        coords.reverse()
    return coords


def _part_profile(line, entries):
    vertices = [Vec2(x, y) for x, y, *_ in line.coords]
    stations = [0.0]
    for a, b in zip(vertices, vertices[1:]):
        stations.append(stations[-1] + (b-a).magnitude)
    measured = sorted((distance, entry["width_m"], entry["offset_m"]) for distance, entry in entries)
    xs, widths, offsets = zip(*measured)
    knots = dict(zip(stations, vertices))
    for distance in xs:
        index = bisect_left(stations, distance)
        nearest_knots = stations[max(0, index-1):index+1]
        if all(abs(distance-knot) > 1e-5 for knot in nearest_knots):
            knots[distance] = Vec2(line.interpolate(distance).coords[0])
    used = []
    for distance, entry in entries:
        radius = entry.get("radius_m")
        if radius is None:
            continue
        span = entry.get("span_m")
        if span is not None:
            start, end = distance - span/2, distance + span/2
            if start < 0 or end > line.length:
                raise ValueError("The bend span must fit on both sides of the checkpoint.")
            a = Vec2(line.interpolate(start).coords[0])
            c = Vec2(line.interpolate(end).coords[0])
            chord = c - a
            half = chord.magnitude / 2
            if half < 1e-6 or any(abs(chord.det(v-a)) / chord.magnitude > 0.04
                                   for station, v in zip(stations, vertices) if start < station < end):
                raise ValueError("Span-based bends require a straight base. Use a corner radius on an existing bend.")
            normal = Vec2(-chord.y, chord.x).normalize()
            side = 1 if entry["bend_side"] == "left" else -1
            sagitta = half**2 / (radius + sqrt(radius**2 - half**2))
            curve = _curve_samples(a, (a+c)*0.5 + normal*(side*sagitta), c)
        else:
            index = min(range(len(stations)), key=lambda i: abs(stations[i] - distance))
            if index == 0 or index == len(stations)-1 or abs(stations[index]-distance) > 0.1:
                raise ValueError("Choose a corner or enter a span and bend direction for a straight segment.")
            a, b, c = vertices[index-1:index+2]
            curve = _curve_samples(a, b, c, radius)
            start = stations[index] - (curve[0]-b).magnitude
            end = stations[index] + (curve[-1]-b).magnitude
        if any(start < other_end-1e-6 and end > other_start+1e-6 for other_start, other_end in used):
            raise ValueError("Two curves overlap. Reduce their spans or fillet radii.")
        used.append((start, end))
        for key in [key for key in knots if start <= key <= end]:
            del knots[key]
        curve_stations = [start + (end-start)*i/(len(curve)-1) for i in range(len(curve))]
        # Preserve a control station even when it lies inside the fillet.
        for key in xs:
            if start < key < end and all(abs(key - k) > 1e-6 for k in curve_stations):
                segment = min(len(curve)-2, int((key-start)/(end-start)*(len(curve)-1)))
                low, high = curve_stations[segment:segment+2]
                knots[key] = curve[segment].lerp(curve[segment+1], (key-low)/(high-low))
        knots.update(zip(curve_stations, curve))
    ordered = sorted(knots.items())
    centers, left, right = [], [], []
    half_widths = interp([s for s, _ in ordered], xs, widths) / 2
    shifts = interp([s for s, _ in ordered], xs, offsets)
    for index, ((_, point), half, shift) in enumerate(zip(ordered, half_widths, shifts)):
        before = ordered[max(0, index-1)][1]
        after = ordered[min(len(ordered)-1, index+1)][1]
        incoming = (point-before).normalize() if before != point else (after-point).normalize()
        outgoing = (after-point).normalize() if after != point else incoming
        direction = incoming + outgoing
        if direction.magnitude < 1e-8:
            raise ValueError("A reversing bend needs separate road segments.")
        tangent = direction.normalize()
        normal = Vec2(-tangent.y, tangent.x)
        center = point + normal * shift
        centers.append(tuple(center))
        left.append(tuple(center + normal * half))
        right.append(tuple(center - normal * half))
    surface = Polygon(left + right[::-1])
    if not surface.is_valid or not LineString(centers).is_simple:
        raise ValueError("Measured edges fold or cross. Review nearby offsets, widths and radii.")
    return LineString(centers), LineString(left), LineString(right), surface


def rebuild_station_road(line, entries, boundary, crs, fallback_width):
    to_metric = Transformer.from_crs(4326, crs, always_xy=True)
    parts = list(line_parts(line))
    groups = defaultdict(list)
    for entry in entries:
        point = Point(to_metric.transform(*entry["point"]))
        nearest = min(range(len(parts)), key=lambda index: parts[index].distance(point))
        part = parts[nearest]
        if part.distance(point) > 0.15:
            raise ValueError("A checkpoint no longer matches the saved base road.")
        groups[nearest].append((part.project(point), entry))
    centers, left, right, surfaces = [], [], [], []
    for index, part in enumerate(parts):
        entries = groups.get(index)
        if entries:
            center, edge_left, edge_right, surface = _part_profile(part, entries)
        else:
            normal = build_road(part, fallback_width, boundary, crs)
            center, edge_left, edge_right, surface = normal.centerline, normal.left, normal.right, normal.surface
        centers.append(center)
        left.append(edge_left)
        right.append(edge_right)
        surfaces.append(surface)

    def clip(features, dimension):
        return unary_union(_parts(unary_union(features).intersection(boundary), dimension))

    return RoadGeometry(clip(centers, 1), clip(left, 1), clip(right, 1), clip(surfaces, 2))
