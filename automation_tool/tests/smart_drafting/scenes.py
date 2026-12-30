"""Small drawings in metres with known answers. The work frame is centred on the test DA."""
import numpy as np
from shapely.geometry import box

from engine.smart_drafting.conditions import Scene
from engine.smart_drafting.frame import WorkFrame
from engine.smart_drafting.model import Drawing, make_line
from engine.smart_drafting.roads import VerifiedWidth, group_roads
from engine.smart_drafting.settings import Settings

FRAME = WorkFrame((-87.907, 42.4304), 0.0)
FOOT = 0.3048


def line(line_id, layer, xy, *, arcs=(), locked=(), **properties):
    """A line from metres. ``arcs`` are index ranges that are true arcs, ``locked`` are vertex indexes."""
    points = [tuple(point) for point in FRAME.to_lonlat(xy).tolist()]
    if arcs:
        properties["corner_fit_arcs"] = [[list(point) for point in points[a:b + 1]] for a, b in arcs]
    if locked:
        properties["locked_vertices"] = [list(points[index]) for index in locked]
    return make_line(FRAME, line_id, layer, points, properties)


def road(name, width, *, length=100.0, shift=0.0, centre=0.0, step=10.0, left=(), right=()):
    """A straight survey road along +X. ``left`` and ``right`` move one edge: (from, to, metres outwards)."""
    xs = np.arange(0, length + 0.01, step)

    def edge(side, changes):
        ys = np.full(len(xs), side * width / 2 + shift)
        for start, end, amount in changes:
            ys[(xs >= start) & (xs <= end)] += side * amount
        return np.column_stack((xs, ys))

    return [line(f"{name}:left", "plat_boc_edges", edge(1, left), road=name), line(f"{name}:right", "plat_boc_edges", edge(-1, right), road=name),
            line(f"{name}:centre", "plat_boc_centerlines", np.column_stack((xs, np.full(len(xs), centre))), road=name)]


def scene(lines, *, widths=(), sources=(), meets=(), boundary=None, **settings):
    """``widths`` are (road, metres, (x, y)) measured in the field."""
    drawing = Drawing(FRAME, list(lines))
    verified = [VerifiedWidth(name.lower(), "BOC", width, at, "test") for name, width, at in widths]
    return Scene(drawing, group_roads(drawing, verified), Settings(**settings), boundary or box(-5000, -5000, 5000, 5000), list(sources),
                 frozenset(frozenset(name.lower() for name in pair) for pair in meets))


def local(points):
    return FRAME.to_local(points)
