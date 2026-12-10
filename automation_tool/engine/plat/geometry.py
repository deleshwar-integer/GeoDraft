"""Reconstruct reviewed plat geometry and place it using surveyed control."""
from math import atan2, cos, degrees, dist, hypot, isfinite, radians, sin

import numpy as np
from pyproj import CRS, Geod, Transformer

from engine.roads.curve_review import calculate_xy_curve

UNIT_METRES = {"m": 1.0, "ft": 0.3048, "us-ft": 1200 / 3937}
DXF_UNITS = {"m": 6, "ft": 2, "us-ft": 21}


def number(value):
    if isinstance(value, bool):
        raise ValueError("expected a finite number")
    result = float(value)
    if not isfinite(result):
        raise ValueError("expected a finite number")
    return result


def xy(value):
    if not isinstance(value, (tuple, list)) or len(value) != 2:
        raise ValueError("expected an [x, y] coordinate")
    return tuple(number(part) for part in value)


def positive(value):
    result = number(value)
    if result <= 0:
        raise ValueError("expected a positive distance")
    return result


def identity(point):
    return tuple(point)


def placement(definition, unit):
    """Fit rotation and translation only. Keep check points out of the fit."""
    if definition is None:
        return identity, None, {"status": "local_draft"}
    crs = CRS.from_user_input(definition["crs"])
    if not crs.is_projected or any(
        abs(axis.unit_conversion_factor - UNIT_METRES[unit]) > 1e-12 for axis in crs.axis_info[:2]
    ):
        raise ValueError("placement CRS must be projected and use the drawing unit")
    tolerance = positive(definition["tolerance"])
    controls = definition["points"]
    identifiers = [item["id"] for item in controls]
    if len(set(identifiers)) != len(identifiers):
        raise ValueError("control and check point IDs must be unique")
    if any(item["role"] not in {"fit", "check"} for item in controls):
        raise ValueError("point role must be fit or check")
    fit = [item for item in controls if item["role"] == "fit"]
    check = [item for item in controls if item["role"] == "check"]
    local = np.array([xy(item["local"]) for item in fit])
    grid = np.array([xy(item["grid"]) for item in fit])
    if len(fit) < 2 or len(set(map(tuple, local))) < 2 or len(set(map(tuple, grid))) < 2:
        raise ValueError("placement requires at least two distinct surveyed fit points")
    if any(xy(point["local"]) in set(map(tuple, local)) or xy(point["grid"]) in set(map(tuple, grid))
           for point in check):
        raise ValueError("check points must be independent of the fitting points")
    a = local - local.mean(axis=0)
    b = grid - grid.mean(axis=0)
    dot = float(np.sum(a * b))
    cross = float(np.sum(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]))
    if abs(dot) + abs(cross) < 1e-12:
        raise ValueError("fit points do not constrain a rotation")
    angle = atan2(cross, dot)
    rotation = np.array([[cos(angle), sin(angle)], [-sin(angle), cos(angle)]])
    shift = grid.mean(axis=0) - local.mean(axis=0) @ rotation

    def place(point):
        return tuple(np.asarray(point) @ rotation + shift)

    residuals = [
        {"id": item["id"], "role": item["role"], "residual": dist(place(xy(item["local"])), xy(item["grid"]))}
        for item in controls
    ]
    within = all(item["residual"] <= tolerance for item in residuals)
    status = "control_conflict" if not within else "controls_passed" if check else "checks_missing"
    return place, Transformer.from_crs(crs, 4326, always_xy=True), {
        "status": status, "crs": crs.to_string(), "unit": unit, "tolerance": tolerance,
        "rotation_deg": degrees(angle), "translation": shift.tolist(), "residuals": residuals,
    }


def approximate_map_transform(reference, unit):
    """Display a local draft around a public map tie, without changing CAD."""
    lon, lat = xy(reference["origin_lon_lat"])
    along_lon, along_lat = xy(reference["along_lon_lat"])
    if any(abs(x) > 180 or abs(y) > 90 for x, y in ((lon, lat), (along_lon, along_lat))):
        raise ValueError("preview anchors must be valid longitude, latitude pairs")
    x0, y0 = xy(reference["local_origin"])
    geod = Geod(ellps="WGS84")
    direction, _, distance = geod.inv(lon, lat, along_lon, along_lat)
    if distance < 0.01:
        raise ValueError("map preview needs two distinct map anchors")
    scale = UNIT_METRES[unit]

    def to_geo(x, y):
        dx, dy = x - x0, y - y0
        bearing = direction - degrees(atan2(dy, dx))
        longitude, latitude, _ = geod.fwd(lon, lat, bearing, hypot(dx, dy) * scale)
        return longitude, latitude

    return to_geo


def build_edge(edge, place):
    """Build an analytic line or arc expressed in the drawing unit."""
    kind = edge["geometry"]
    if kind == "line":
        origin = xy(edge["start"])
        if "end" in edge:
            target = xy(edge["end"])
        else:
            bearing = radians(number(edge["bearing_deg"]))
            length = positive(edge["length"])
            target = (origin[0] + length * sin(bearing), origin[1] + length * cos(bearing))
        start, end = place(origin), place(target)
        if dist(start, end) == 0:
            raise ValueError("line endpoints are identical")
        return {"type": "line", "start": start, "end": end}

    radius = positive(edge["radius"])
    if kind == "tangent_arc":
        points = [place(xy(item)) for item in edge["tangents"]]
        center, _, start, sweep = calculate_xy_curve(points, radius)
        return {"type": "arc", "center": tuple(center), "radius": radius,
                "start_deg": degrees(start) % 360, "sweep_deg": degrees(sweep)}
    if kind != "arc":
        raise ValueError(f"unsupported geometry {kind!r}")
    center = place(xy(edge["center"]))
    reference = place(xy(edge["start"]))
    tolerance = positive(edge["dimension_tolerance"])
    if abs(dist(center, reference) - radius) > tolerance:
        raise ValueError("arc start point conflicts with the recorded radius")
    start = atan2(reference[1] - center[1], reference[0] - center[0])
    if "arc_length" in edge:
        turn = {"cw": -1, "ccw": 1}[edge["turn"]]
        sweep = turn * degrees(positive(edge["arc_length"]) / radius)
    else:
        sweep = number(edge["sweep_deg"])
    if not 0 < abs(sweep) < 360:
        raise ValueError("arc sweep must be nonzero and shorter than 360 degrees")
    if "end" in edge:
        end = place(xy(edge["end"]))
        angle = start + radians(sweep)
        expected_end = (center[0] + radius * cos(angle), center[1] + radius * sin(angle))
        if dist(expected_end, end) > tolerance:
            raise ValueError("arc end point conflicts with the recorded radius or sweep")
    return {"type": "arc", "center": center, "radius": radius,
            "start_deg": (degrees(start) + min(sweep, 0)) % 360, "sweep_deg": abs(sweep)}


def endpoints(shape):
    if shape["type"] == "line":
        return [shape["start"], shape["end"]]
    return arc_points(shape, 1)


def arc_points(shape, segments):
    x, y = shape["center"]
    start = radians(shape["start_deg"])
    step = radians(shape["sweep_deg"]) / segments
    radius = shape["radius"]
    return [(x + radius * cos(start + step * i), y + radius * sin(start + step * i))
            for i in range(segments + 1)]
