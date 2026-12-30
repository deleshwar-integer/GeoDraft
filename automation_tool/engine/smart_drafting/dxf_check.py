"""Export a draft to DXF, open the file again, and compare every line with the one that was drawn.

This proves that the file holds the drawing. It says nothing about how well the drawing fits the ground.
"""
from io import StringIO
from math import acos, ceil, cos, sin, tau
from pathlib import Path

import ezdxf
from ezdxf.math import bulge_to_arc
import numpy as np
from shapely.geometry import LineString, Point

from engine.boundary.core import load_boundary
from engine.cad.crs import saved_cad_options, select_cad_crs
from engine.cad.drafting import CAD_LAYERS, PLAT_CAD_LAYERS
from engine.cad.layer_export import DEFAULT_LAYERS
from engine.cad.manual_draft import build_manual_draft, drafted_objects, edited_layer

# The exporter writes nine decimals. Anything above this is a change and not rounding.
TOLERANCE_M = 0.001
# Curves are compared as short chords this close to the true arc.
FLATTEN_M = 0.0002
STRAIGHT_BULGE = 1e-12
NAMES = {**{name: entry[0] for name, entry in CAD_LAYERS.items()}, **{name: entry[0] for name, entry in PLAT_CAD_LAYERS.items()}}


def _arc_count(properties) -> int:
    """``properties`` is a table row or an object's own properties."""
    arcs = properties.get("corner_fit_arcs") if properties is not None else None
    return sum(isinstance(arc, list) and len(arc) > 2 for arc in arcs) if isinstance(arcs, list) else 0


def _trace(entity, step: float) -> np.ndarray:
    """Points along a polyline. Arcs come straight from their bulge, so no curve approximation adds its own error."""
    vertices = entity.get_points("xyb")
    if entity.closed:
        vertices.append((*vertices[0][:2], 0.0))
    points = []
    for (x, y, bulge), (next_x, next_y, _) in zip(vertices, vertices[1:]):
        points.append((x, y))
        if abs(bulge) <= STRAIGHT_BULGE:
            continue
        centre, start, end, radius = bulge_to_arc((x, y), (next_x, next_y), bulge)
        sweep = (end - start) % tau
        pieces = max(2, ceil(sweep / (2 * acos(max(0.0, 1 - step / radius)))))
        inner = [(centre.x + radius * cos(start + sweep * k / pieces), centre.y + radius * sin(start + sweep * k / pieces)) for k in range(1, pieces)]
        points += inner if bulge > 0 else inner[::-1]
    return np.array([*points, vertices[-1][:2]])


def _expected(folder: Path, layers, drafting, projection):
    """Every submitted line in drawing coordinates, with the DXF layer it belongs to."""
    for name, collection in layers.items():
        for index, row in edited_layer(name, collection).iterrows():
            yield f"{name} line {index + 1}", name, [point[:2] for point in row.geometry.coords], _arc_count(row)
    for item in (item for items in drafted_objects(drafting).values() for item in items):
        if item["layer"] != "drafted_dimensions" and not item.get("removed"):
            yield item["id"], item["layer"], item["points"], _arc_count(item.get("properties"))


def verify_export(folder: Path, layers, drafting=None, *, all_layers=False) -> dict:
    """Round trip through DXF. Distances are in metres on the ground grid of the drawing's CRS."""
    dxf, _, summary = build_manual_draft(folder, layers, drafting, all_layers=all_layers)
    drawing = ezdxf.read(StringIO(dxf.decode("utf-8"), newline=None))
    projection = select_cad_crs(load_boundary(folder / "boundary.geojson"), saved_cad_options(folder / "cad_georeference.json"))
    scale = projection.metres_per_unit
    entities = {}
    for entity in drawing.modelspace().query("LWPOLYLINE"):
        bulges = sum(bool(abs(bulge) > STRAIGHT_BULGE) for *_, bulge in entity.get_points("xyb"))
        entities.setdefault(entity.dxf.layer, []).append((LineString(_trace(entity, FLATTEN_M / scale)), bulges))
    result = {"lines": 0, "matched": 0, "arcs_expected": 0, "arcs_found": 0, "max_difference_m": 0.0, "skipped_layers": [], "problems": []}
    used = set()
    for label, name, points, arcs in _expected(folder, layers, drafting, projection):
        cad = NAMES[name]
        # The export leaves this layer out, or draws the survey centrelines in place of the mapped ones.
        replaced = name == "road_centerlines" and (layers.get("plat_boc_centerlines") or (folder / "plat_boc_centerlines.geojson").is_file())
        if replaced or not (all_layers or name in DEFAULT_LAYERS):
            if name not in result["skipped_layers"]:
                result["skipped_layers"].append(name)
            continue
        result["lines"] += 1
        result["arcs_expected"] += arcs
        xy = np.column_stack(projection.drawing_xy(*np.array(points, dtype=float).T))
        line = LineString(xy)
        best = None
        for index, (candidate, bulges) in enumerate(entities.get(cad, ())):
            if (cad, index) in used or candidate.distance(Point(xy[0])) * scale > TOLERANCE_M:
                continue
            # Arc samples lie on the arc, and so do the arc's own points on the line through the samples, within the sampling gap.
            gap = max(candidate.distance(Point(point)) for point in xy) * scale
            reach = abs(candidate.length - line.length) * scale if not arcs else 0.0
            if best is None or max(gap, reach) < best[0]:
                best = (float(max(gap, reach)), index, bulges)
        if best is None or best[0] > TOLERANCE_M:
            result["problems"].append(f"{label} is not in the DXF at the same place.")
            continue
        used.add((cad, best[1]))
        result["matched"] += 1
        result["arcs_found"] += best[2]
        result["max_difference_m"] = max(result["max_difference_m"], best[0])
    if result["arcs_found"] < result["arcs_expected"]:
        result["problems"].append(f"{result['arcs_expected'] - result['arcs_found']} arcs were written as straight pieces.")
    if drawing.units != projection.unit_code:
        result["problems"].append("The DXF unit does not match the drawing unit of the run.")
    if drawing.audit().has_errors:
        result["problems"].append("The DXF has structural errors.")
    dimensions = sum(item["layer"] == "drafted_dimensions" and not item.get("removed") for items in drafted_objects(drafting).values() for item in items)
    found = len(drawing.modelspace().query('DIMENSION[layer=="DRAFT_DIMENSIONS"]'))
    if found != dimensions:
        result["problems"].append(f"{dimensions} dimensions were drawn and {found} are in the DXF.")
    info = projection.candidate.info
    return {**result, "max_difference_m": round(result["max_difference_m"], 7), "passed": not result["problems"], "dimensions": found, "tolerance_m": TOLERANCE_M,
            "unit": projection.drawing_unit, "crs": {"id": info["id"] if info["authority"] else "custom", "name": info["name"]}, "summary": summary,
            "note": "Checks the file against the drawing. It does not measure accuracy on the ground."}
