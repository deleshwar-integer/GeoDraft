"""Resolve verified plat corner returns against the mapped roads and estimated edges."""
from math import ceil, cos, degrees, hypot, sin

from pyproj import CRS, Transformer
from shapely import transform
from shapely.geometry import LineString, shape

from engine.roads.curve_review import calculate_xy_curve
from engine.plat.field import road_key
from engine.plat.geometry import UNIT_METRES

QUADRANTS = {"NE": (1, 1), "NW": (-1, 1), "SE": (1, -1), "SW": (-1, -1)}


def _intersections(first, second):
    points = {}
    for a in first:
        for b in second:
            crossing = a.intersection(b)
            if crossing.is_empty:
                continue
            candidates = [crossing] if crossing.geom_type == "Point" else getattr(crossing, "geoms", ())
            for point in candidates:
                if point.geom_type == "Point":
                    key = round(point.x, 2), round(point.y, 2)
                    points.setdefault(key, (point, a, b))
    return list(points.values())


def _leg(line, corner, direction, radius):
    station = line.project(corner)
    length = max(12, 2.5 * radius)
    candidates = []
    for target in (max(0, station - length), min(line.length, station + length)):
        end = line.interpolate(target)
        dx, dy = end.x - corner.x, end.y - corner.y
        distance = hypot(dx, dy)
        if distance < 2 or (dx * direction[0] + dy * direction[1]) / distance < 0.3:
            continue
        tangent = LineString([corner, end])
        if all(tangent.distance(line.interpolate(station + (target - station) * fraction)) <= 0.4
               for fraction in (0.25, 0.5, 0.75)):
            candidates.append(end.coords[0])
    return candidates[0] if len(candidates) == 1 else None


def _arc_coordinates(center, radius, start, sweep, to_geo):
    steps = max(3, ceil(degrees(sweep) / 2))
    return [to_geo(center.x + radius * cos(start + sweep * i / steps),
                   center.y + radius * sin(start + sweep * i / steps)) for i in range(steps + 1)]


def manual_curve_preview(points, value, unit):
    lon, lat = points[1]
    local = CRS.from_proj4(f"+proj=aeqd +lon_0={lon} +lat_0={lat} +datum=WGS84 +units=m")
    to_xy = Transformer.from_crs(4326, local, always_xy=True).transform
    to_geo = Transformer.from_crs(local, 4326, always_xy=True).transform
    controls = [to_xy(*point, errcheck=True) for point in points]
    if any(hypot(*point) > 1000 for point in controls):
        raise ValueError("Pick both tangent points within 1 km of the corner.")
    radius = value * UNIT_METRES[unit]
    center, _, start, sweep = calculate_xy_curve(controls, radius)
    return {"type": "Feature",
            "geometry": {"type": "LineString", "coordinates": _arc_coordinates(center, radius, start, sweep, to_geo)},
            "properties": {"feature": "pdf_curve", "type": "arc", "status": "plat_curve_preview",
                           "radius": value, "unit": unit, "sweep_deg": degrees(sweep),
                           "map_reference": "Tangent points selected on the map"}}


def _match_curve(curve, lines, edges, to_geo, source):
    if curve.get("association") != "verified":
        return "PDF curve association needs review", None, None
    road, cross_road = (road_key(curve.get(key) or "") for key in ("road", "cross_road"))
    if not road or not cross_road or road == cross_road:
        return "Both intersecting road names are required", None, None
    junctions = _intersections(lines.get(road, ()), lines.get(cross_road, ()))
    if len(junctions) != 1:
        return ("Multiple intersections match the PDF road names" if junctions else "Named intersection missing from mapped roads"), None, None
    junction = junctions[0][0]
    location = list(to_geo(junction.x, junction.y))
    if curve.get("curve_role") != "corner_return":
        return "Junction located. This curve needs its own map controls", location, None
    direction = QUADRANTS.get(curve.get("corner"))
    edge = curve.get("edge")
    if not direction or edge not in {"ROW", "BOC", "EOC"}:
        return "Junction located. Geographic corner and road edge need confirmation", location, None
    radii = {(item["value"], item["unit"]) for item in curve["measurements"]
             if item["kind"] == "radius" and item["status"] == "readable"
             and item["value"] is not None and item["unit"] in UNIT_METRES}
    if len(radii) != 1 or "radius" in curve["drawing"].get("conflicting_or_ambiguous", []):
        return "Junction located. Radius or unit needs confirmation", location, None
    value, unit = radii.pop()
    radius_m = value * UNIT_METRES[unit]
    matches = [(point, a, b) for point, a, b in _intersections(edges.get((edge, road), ()),
                                                               edges.get((edge, cross_road), ()))
               if point.distance(junction) <= 45 and (point.x - junction.x) * direction[0] > 0.5
               and (point.y - junction.y) * direction[1] > 0.5]
    if len(matches) != 1:
        return "Junction located. Two matching edge tangents are required at the selected corner", location, None
    point, a, b = matches[0]
    endpoints = [_leg(line, point, direction, radius_m) for line in (a, b)]
    if None in endpoints:
        return "Junction located. The estimated edge tangents are ambiguous or too short", location, None
    try:
        center, _, start, sweep = calculate_xy_curve([endpoints[0], point.coords[0], endpoints[1]], radius_m)
    except ValueError as error:
        return str(error), location, None
    declared_sweep = curve["drawing"].get("derived", {}).get("delta_deg")
    declared_sweep = next((item["value"] for item in curve["measurements"]
                           if item["kind"] == "delta" and item["status"] == "readable"), declared_sweep)
    if declared_sweep is not None and abs(degrees(sweep) - declared_sweep) > 5:
        return "Mapped corner angle conflicts with the PDF curve", location, None
    coordinates = _arc_coordinates(center, radius_m, start, sweep, to_geo)
    feature = {"type": "Feature", "geometry": {"type": "LineString", "coordinates": coordinates},
               "properties": {"feature": "pdf_curve", "type": "arc", "status": "plat_curve_preview",
                              "id": curve["id"], "label": f"{curve['road']} corner",
                              "road": curve["road"], "cross_road": curve["cross_road"],
                              "corner": curve["corner"], "edge": edge, "radius": value, "unit": unit,
                              "sweep_deg": degrees(sweep), "map_reference": source}}
    return "Estimated arc preview", location, feature


def map_curve_previews(curves, lines, features, to_xy, to_geo, source):
    by_name, by_edge = {}, {}
    for name, line in lines:
        by_name.setdefault(name, []).append(line)
    for feature in features:
        props = feature["properties"]
        key = props["feature"], road_key(props["road"])
        by_edge.setdefault(key, []).append(transform(shape(feature["geometry"]), to_xy, interleaved=False))
    previews, checks = [], []
    for curve in curves:
        message, location, feature = _match_curve(curve, by_name, by_edge, to_geo, source)
        checks.append({"pdf_sha256": curve["pdf_sha256"], "id": curve["id"], "message": message,
                       "lon_lat": location, "preview": feature is not None})
        if feature is not None:
            previews.append(feature)
    return previews, checks
