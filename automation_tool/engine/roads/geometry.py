"""Build preliminary corridor geometry in a projected metre CRS."""
from dataclasses import dataclass

from pyproj import CRS
from shapely import BufferCapStyle, BufferJoinStyle, offset_curve
from shapely.ops import unary_union

from engine.roads.processor import _parts


@dataclass(frozen=True)
class RoadGeometry:
    centerline: object
    left: object
    right: object
    surface: object


def require_metric(crs):
    crs = CRS.from_user_input(crs)
    if not crs.is_projected or any(axis.unit_conversion_factor != 1 for axis in crs.axis_info[:2]):
        raise ValueError("Engineering geometry requires a projected metre CRS")


def line_parts(geometry):
    for part in _parts(geometry, 1):
        yield from getattr(part, "geoms", (part,))


def road_edge(centerline, offset, boundary):
    curves = [offset_curve(part, offset, join_style=BufferJoinStyle.round)
              for part in line_parts(centerline)]
    return unary_union(_parts(unary_union(curves).intersection(boundary), 1))


def road_surface(centerline, width, boundary):
    surface = centerline.buffer(width / 2, cap_style=BufferCapStyle.flat,
                                join_style=BufferJoinStyle.round)
    return unary_union(_parts(surface.intersection(boundary), 2))


def build_road(centerline, width, boundary, crs):
    require_metric(crs)
    clipped = unary_union(_parts(centerline.intersection(boundary), 1))
    half = width / 2
    return RoadGeometry(clipped, road_edge(centerline, half, boundary),
                        road_edge(centerline, -half, boundary),
                        road_surface(centerline, width, boundary))
