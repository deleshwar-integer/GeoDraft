"""Measure model geometry in metres and feet."""
from math import dist

from engine.roads.geometry import line_parts
from engine.roads.width import FEET_TO_METRES


def distance(value):
    return {"m": round(value, 3), "ft": round(value / FEET_TO_METRES, 2)}


def area(value):
    return {"m2": round(value, 3), "ft2": round(value / FEET_TO_METRES**2, 2)}


def measure_road(road, width, boundary):
    return {
        "width": distance(width),
        "centerline_length": distance(road.centerline.length),
        "left_edge_length": distance(road.left.length),
        "right_edge_length": distance(road.right.length),
        "surface_area": area(road.surface.area),
        "boundary_clearance": (
            None if road.surface.is_empty else distance(road.surface.distance(boundary.boundary))
        ),
        "segment_lengths": [distance(dist(start[:2], end[:2]))
                            for part in line_parts(road.centerline)
                            for start, end in zip(part.coords, list(part.coords)[1:])],
    }
