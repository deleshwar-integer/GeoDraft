"""Trim modeled road corridors and propose circular BOC transitions."""
from collections import defaultdict
from math import acos, atan2, pi, tan

from ezdxf.math import Vec2
from pyproj import Transformer
from shapely import STRtree, transform
from shapely.geometry import LineString, Point, Polygon, shape
from shapely.ops import unary_union

from engine.roads.curve_review import calculate_xy_curve


def clean_corridors(features, crs, mask):
    """Trim each edge only against overlapping corridors of its own type and level."""
    to_grid = Transformer.from_crs(4326, crs, always_xy=True).transform
    to_geo = Transformer.from_crs(crs, 4326, always_xy=True).transform
    boundary = transform(mask, to_grid, interleaved=False)
    groups = defaultdict(dict)
    for feature in features:
        props = feature["properties"]
        pairs = groups[props["feature"], props["level"]]
        pairs.setdefault(props["corridor_id"], []).append(
            (feature, transform(shape(feature["geometry"]), to_grid, interleaved=False)))

    cleaned, arcs, endpoints = [], [], []

    def add_arc(center, radius, start, sweep, kind):
        points = [tuple(center + Vec2.from_angle(start + sweep * step / 32, radius))
                  for step in range(33)]
        line = LineString(points)
        if not boundary.covers(line):
            return
        record = {"arc_id": len(arcs), "kind": kind, "radius_m": radius}
        controls = [list(to_geo(*points[index])) for index in (0, 16, 32)]
        arcs.append({**record, "geometry": line, "points": controls})
        endpoints.extend({**record, "geometry": Point(point)} for point in (points[0], points[-1]))

    for (edge_type, _), corridors in groups.items():
        pairs = list(corridors.values())
        polygons = [Polygon([*left.coords, *reversed(right.coords)])
                    for ((_, left), (_, right)) in pairs]
        valid = [polygon if polygon.is_valid else Polygon() for polygon in polygons]
        tree = STRtree(valid)
        cap_points = set()
        for index, (pair, polygon) in enumerate(zip(pairs, valid)):
            neighbors = [valid[i] for i in tree.query(polygon, predicate="intersects") if i != index]
            overlap = unary_union([other for other in neighbors if polygon.intersection(other).area > 1e-6])
            for feature, edge in pair:
                line = edge.difference(overlap) if not overlap.is_empty else edge
                cleaned.append((feature, transform(line, to_geo, interleaved=False)))
            if edge_type != "BOC" or polygon.is_empty:
                continue
            (_, left), (_, right) = pair
            for end, inward in ((0, 1), (-1, -2)):
                a, b = Vec2(left.coords[end]), Vec2(right.coords[end])
                cap = LineString([a, b])
                if tree.query(cap.buffer(0.02), predicate="intersects").size > 1:
                    continue
                cap_points.update((tuple(a), tuple(b)))
                center = (a + b) / 2
                inside = (Vec2(left.coords[inward]) + Vec2(right.coords[inward])) / 2
                start = atan2(a.y - center.y, a.x - center.x)
                if Vec2.from_angle(start + pi / 2).dot(inside - center) > 0:
                    start += pi
                add_arc(center, a.distance(b) / 2, start, pi, "Road end")
        if edge_type != "BOC":
            continue
        outline = unary_union(valid)
        polygons = outline.geoms if outline.geom_type == "MultiPolygon" else (outline,)
        for polygon in polygons:
            for ring in (polygon.exterior, *polygon.interiors):
                points = list(ring.coords)[:-1]
                for index, middle in enumerate(points):
                    before, after = points[index - 1], points[(index + 1) % len(points)]
                    if middle in cap_points:
                        continue
                    a, b = Vec2(before) - Vec2(middle), Vec2(after) - Vec2(middle)
                    leg = min(a.magnitude, b.magnitude)
                    if leg < 0.05:
                        continue
                    angle = acos(max(-1, min(1, a.dot(b) / (a.magnitude * b.magnitude))))
                    if not pi / 18 < angle < 17 * pi / 18:
                        continue
                    radius = min(leg * 0.3, 6) * tan(angle / 2)
                    center, radius, start, sweep = calculate_xy_curve((before, middle, after), radius)
                    add_arc(center, radius, start, sweep, "Corner")
    return cleaned, arcs, endpoints
