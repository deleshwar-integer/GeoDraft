"""Approximate at-grade junctions using shared centerline vertices."""
from collections import defaultdict

from shapely import STRtree
from shapely.geometry import Point
from shapely.ops import unary_union

from engine.roads.geometry import line_parts


def junctions(roads, boundary):
    vertices = defaultdict(dict)
    for road_id, line, width, level in roads:
        for part in line_parts(line):
            for coord in part.coords:
                xy = tuple(coord[:2])
                vertices[level, xy][road_id] = width
    lines = [road[1] for road in roads]
    tree = STRtree(lines)
    for index, (road_id, line, width, level) in enumerate(roads):
        for neighbor in tree.query(line, predicate="intersects"):
            if neighbor <= index:
                continue
            other_id, other_line, other_width, other_level = roads[neighbor]
            if level != other_level:
                continue
            intersection = line.intersection(other_line)
            for point in getattr(intersection, "geoms", (intersection,)):
                if point.geom_type == "Point" and not point.is_empty:
                    vertices[level, (point.x, point.y)].update({road_id: width, other_id: other_width})
    output = []
    occupied = defaultdict(lambda: unary_union([]))
    for (level, xy), members in sorted(vertices.items()):
        if len(members) < 2:
            continue
        patch = Point(xy).buffer(min(members.values()) / 2).intersection(boundary)
        patch = patch.difference(occupied[level])
        if patch.area:
            output.append((patch, dict(road_ids=sorted(members), level=level,
                                       method="at_grade_centerline_connection",
                                       quality="approximate_requires_verification")))
            occupied[level] = occupied[level].union(patch)
    return output, occupied
