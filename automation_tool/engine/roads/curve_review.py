"""Circular drafting geometry and review stations."""
from hashlib import sha256
from math import acos, atan2, ceil, cos, degrees, pi, sin, tan

import geopandas as gpd
from ezdxf.math import Vec2
from pyproj import Transformer
from pyproj.enums import TransformDirection
from shapely import STRtree
from shapely.geometry import LineString, Point

from engine.boundary.core import is_lonlat
from engine.roads.width import parse_width


def calculate_curve(definition, projection):
    if not isinstance(definition, dict):
        raise ValueError("Each curve must be an object.")
    points = definition.get("points")
    if not isinstance(points, list) or len(points) != 3 or not all(map(is_lonlat, points)):
        raise ValueError("A curve needs three valid longitude, latitude points.")
    radius = definition.get("radius")
    radius = parse_width(radius) / projection.metres_per_unit if radius is not None else None
    return calculate_xy_curve([projection.drawing_xy(*point) for point in points], radius)


def calculate_xy_curve(points, radius):
    first, middle, last = map(Vec2, points)
    a, b = first - middle, last - middle
    if min(a.magnitude, b.magnitude) < 1e-8:
        raise ValueError("The curve control points must be distinct.")
    cross = a.det(b)
    if abs(cross) <= a.magnitude * b.magnitude * 1e-8:
        raise ValueError("The curve control points must form a bend.")

    if radius is not None:
        u, v = a.normalize(), b.normalize()
        angle = acos(max(-1, min(1, u.dot(v))))
        setback = radius / tan(angle / 2)
        if setback > min(a.magnitude, b.magnitude):
            raise ValueError("Radius is too large for the available tangent legs.")
        first, last = middle + u * setback, middle + v * setback
        center = middle + (u + v).normalize(radius / sin(angle / 2))
        # AutoCAD stores arcs counterclockwise. A fillet follows the minor sweep.
        if (first - center).det(last - center) < 0:
            first, last = last, first
    else:
        a_square, b_square = a.dot(a), b.dot(b)
        center = middle + Vec2(a_square * b.y - b_square * a.y,
                              a.x * b_square - b.x * a_square) / (2 * cross)
        radius = (first - center).magnitude
        if (middle - first).det(last - first) < 0:
            first, last = last, first
    start = atan2(first.y - center.y, first.x - center.x)
    end = atan2(last.y - center.y, last.x - center.x)
    sweep = (end - start) % (2 * pi)
    if not 0 < sweep < 2 * pi:
        raise ValueError("Unable to form a circular arc from these points.")
    return center, radius, start, sweep


def curve_features(definitions, projection):
    if not isinstance(definitions, dict) or len(definitions) > 200:
        raise ValueError("Supply up to 200 review curves.")
    records = []
    for curve_id, definition in definitions.items():
        center, radius, start, sweep = calculate_curve(definition, projection)
        count = max(2, ceil(degrees(sweep) / 2))
        path = []
        for index in range(count + 1):
            angle = start + sweep * index / count
            x = (center.x + radius * cos(angle) - projection.offset[0]) / projection.grid_to_drawing_scale
            y = (center.y + radius * sin(angle) - projection.offset[1]) / projection.grid_to_drawing_scale
            path.append(projection.candidate.transformer.transform(x, y, direction=TransformDirection.INVERSE))
        records.append({
            "curve_id": curve_id, "points": definition["points"], "radius": definition.get("radius"),
            "radius_m": radius * projection.metres_per_unit,
            "arc_length_m": radius * sweep * projection.metres_per_unit,
            "sweep_deg": degrees(sweep), "geometry": LineString(path),
        })
    return gpd.GeoDataFrame(records, geometry="geometry", crs=4326) if records else gpd.GeoDataFrame(
        geometry=[], crs=4326)


def review_points(centerlines):
    lines = [(row.road_id, row.get("name"), row.get("level"), part)
             for _, row in centerlines.iterrows()
             for part in getattr(row.geometry, "geoms", (row.geometry,)) if not part.is_empty]
    tree = STRtree([line for _, _, _, line in lines])
    records = []
    for index, (road_id, name, level, line) in enumerate(lines):
        stations = {}

        def add(point, kind, controls=None):
            key = tuple(round(value, 3) for value in point.coords[0][:2])
            previous = stations.get(key, {})
            station = line.project(point)
            before = line.interpolate(max(0, station - 5))
            after = line.interpolate(min(line.length, station + 5))
            stations[key] = {
                "direction": [list(before.coords[0][:2]), list(after.coords[0][:2])],
                "geometry": point,
                "road_id": road_id, "road_name": name,
                "station_m": round(station, 2), "kind": kind,
                "controls": controls or previous.get("controls"),
            }

        count = max(3, ceil(line.length / 35))
        for i in range(count):
            add(line.interpolate((i + 0.5) / count, normalized=True), "Width checkpoint")
        points = list(line.coords)
        for a, b, c in zip(points, points[1:], points[2:]):
            incoming, outgoing = Vec2(b) - Vec2(a), Vec2(c) - Vec2(b)
            if not incoming.magnitude or not outgoing.magnitude:
                continue
            turn = abs(degrees(atan2(incoming.det(outgoing), incoming.dot(outgoing))))
            if 15 <= turn < 170:
                add(Point(b), "Corner", [list(a[:2]), list(b[:2]), list(c[:2])])
                approach = min(8, incoming.magnitude/2, outgoing.magnitude/2)
                if approach >= 1:
                    add(Point(Vec2(b)-incoming.normalize(approach)), "Curve approach")
                    add(Point(Vec2(b)+outgoing.normalize(approach)), "Curve departure")
            elif 3 <= turn < 15 and not any(Point(b).distance(record["geometry"]) < 5 for record in stations.values()):
                add(Point(b), "Bend width")
        for match in tree.query(line, predicate="intersects"):
            other_id, _, other_level, other = lines[match]
            if match == index or road_id == other_id or level != other_level:
                continue
            crossing = line.intersection(other)
            for point in getattr(crossing, "geoms", (crossing,)):
                if point.geom_type == "Point" and not point.is_empty:
                    station = line.project(point)
                    for approach in (station-5, station+5):
                        if 0 < approach < line.length:
                            add(line.interpolate(approach), "Junction approach")
        records.extend(stations.values())
    if not records:
        return gpd.GeoDataFrame(geometry=[], crs=centerlines.crs)
    frame = gpd.GeoDataFrame(records, crs=centerlines.crs).to_crs(4326)
    transformer = Transformer.from_crs(centerlines.crs, 4326, always_xy=True)
    frame["checkpoint_id"] = [
        sha256(f"{road}:{point.x:.8f}:{point.y:.8f}".encode()).hexdigest()[:24]
        for road, point in zip(frame["road_id"], frame.geometry)
    ]
    frame = frame.drop_duplicates("checkpoint_id")
    frame["controls"] = frame["controls"].map(
        lambda points: [list(transformer.transform(*point)) for point in points] if points else None)
    frame["direction"] = frame["direction"].map(
        lambda points: [list(transformer.transform(*point)) for point in points])
    return frame
