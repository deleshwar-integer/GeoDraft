"""Build preliminary proposals from selected road sides or manual lines."""
from math import isfinite

from engine.roads.geometry import road_edge, require_metric
from engine.roads.measurement import distance


def propose_alignment(centerline, width, boundary, crs, *, side, setback, edited_line=None):
    require_metric(crs)
    if side not in {"left", "right"} or not isfinite(setback) or setback < 0:
        raise ValueError("Choose left or right with a nonnegative setback in metres")
    sign = 1 if side == "left" else -1
    if edited_line is not None and edited_line.geom_type not in {"LineString", "MultiLineString"}:
        raise ValueError("A manually edited alignment must be linear")
    route = (edited_line.intersection(boundary) if edited_line is not None
             else road_edge(centerline, sign * (width / 2 + setback), boundary))
    return route, {
        "side": side, "setback_m": setback, "length": distance(route.length),
        "alignment_source": "manual_edit" if edited_line is not None else "model_offset",
        "approval_status": "preliminary_requires_survey_and_engineering_approval",
    }


def proposed_crossings(route, road_centerlines):
    intersection = route.intersection(road_centerlines)
    parts = getattr(intersection, "geoms", (intersection,))
    return [point for point in parts if point.geom_type == "Point" and not point.is_empty]
