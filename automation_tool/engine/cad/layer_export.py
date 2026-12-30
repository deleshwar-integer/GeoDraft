"""Selectable CAD export layers and filtered copies of finished drawings."""
from collections import Counter
from hashlib import sha256
from io import BytesIO, StringIO
import json
from math import dist
import re
from zipfile import ZIP_DEFLATED, ZipFile

import ezdxf
from pyproj import Transformer
from shapely.geometry import shape

from engine.cad.drafting import fit_model_view, traces

GROUPS = {
    "parcels": ("Parcel boundaries", ("PARCEL_BOUNDARIES", "PARCEL_ROW_REVIEW", "REGRID_PARCELS", "PARCEL_ADDRESS_LABELS")),
    "plat_row_edges": ("ROW", ("PLAT_ROW",)),
    "plat_boc_edges": ("BOC", ("PLAT_BOC",)),
    "plat_eoc_edges": ("EOP", ("PLAT_EOC",)),
    "road_centerlines": ("Road centerlines (inner lines)", ("ROAD_CENTERLINES",)),
    "road_left_edges": ("Drafted left road edges", ("ROAD_LEFT_EDGES",)),
    "road_right_edges": ("Drafted right road edges", ("ROAD_RIGHT_EDGES",)),
    "observed_road_edges": ("Observed road edges", ("OBSERVED_ROAD_EDGES",)),
    "road_surfaces": ("Road surfaces", ("ROAD_SURFACES",)),
    "road_junctions": ("Road junctions", ("ROAD_JUNCTIONS",)),
    "boundary": ("Project boundary", ("DA_BOUNDARY",)),
    "engineering_buildings": ("Buildings", ("BUILDINGS",)),
    "plat_width_dimensions": ("Plat width dimensions", ("PLAT_WIDTH_DIMENSIONS",)),
    "road_dimensions": ("Road dimensions", ("ROAD_DIMENSIONS",)),
    "plat_field_points": ("Plat field points", ("PLAT_FIELD_POINTS",)),
    "plat_boc_midpoints": ("BOC midpoint references", ("PLAT_BOC_MIDPOINTS",)),
    "plat_boc_centerlines": ("BOC centerline", ("PLAT_BOC_CENTERLINES",)),
    "plat_corner_arcs": ("BOC corner and road-end arcs", ("PLAT_BOC_ARCS",)),
    "plat_arc_endpoints": ("BOC arc endpoint points", ("PLAT_BOC_ARC_ENDPOINTS",)),
    "drafting_points": ("Drafting points", ("DRAFTING_POINTS",)),
    "fiber_alignments": ("Fiber alignments", ("PROPOSED_FIBER",)),
    "road_crossings": ("Road crossings", ("PROPOSED_CROSSINGS",)),
    "review_flags": ("Review flags", ("QC_FLAGS",)),
    "review_points": ("Review checkpoints", ("REVIEW_CHECKPOINTS",)),
    "review_curves": ("Review curves and radius dimensions", ("REVIEW_CURVES", "CURVE_DIMENSIONS")),
    "reference_circle": ("Reference circle", ("GEO_MEASUREMENTS",)),
    "geo_base": ("Geolocation marker and controls", ("GEO_BASE_POINT", "GEO_CONTROL_POINTS")),
    "draft_notes": ("Drawing notes (DXF only)", ("DRAFT_NOTES",)),
    "drafted_dimensions": ("Drafted dimensions", ("DRAFT_DIMENSIONS",)),
}
# What an export holds unless more is asked for: parcels with their house numbers, the DA, and ROW, BOC and edge of
# pavement with their measurements. Edge of pavement is the EOC survey layer or supplied linework on
# observed_road_edges, which also holds the lines an engineer drew. The engine's own curves (plat_corner_arcs) and
# working geometry are left out.
DEFAULT_LAYERS = frozenset({
    "parcels", "boundary", "plat_row_edges", "plat_boc_edges", "plat_eoc_edges", "observed_road_edges",
    "plat_width_dimensions", "drafted_dimensions",
})


PICKABLE_LINES = frozenset({
    "road_centerlines", "road_left_edges", "road_right_edges", "observed_road_edges",
    "plat_boc_centerlines", "plat_corner_arcs",
})


def _excluded_line_handles(folder, drawing, selected, line_ids, metadata):
    indexes = {}
    for line_id in line_ids:
        match = re.fullmatch(r"([a-z_]+):([0-9]{1,7})", line_id)
        if not match or match[1] not in PICKABLE_LINES:
            raise ValueError("A selected map line is invalid.")
        if match[1] in selected or (match[1] == "plat_corner_arcs" and "plat_arc_endpoints" in selected):
            indexes.setdefault(match[1], set()).add(int(match[2]))
    handles = set()
    if arc_indexes := indexes.pop("plat_corner_arcs", None):
        model = drawing.modelspace()
        arcs = model.query('ARC[layer=="PLAT_BOC_ARCS"]')
        points = model.query('POINT[layer=="PLAT_BOC_ARC_ENDPOINTS"]')
        if max(arc_indexes) >= len(arcs) or len(points) != 2 * len(arcs):
            raise ValueError("Could not match a selected BOC arc to the DXF.")
        for index in arc_indexes:
            handles.add(arcs[index].dxf.handle)
            handles.update(point.dxf.handle for point in points[2 * index:2 * index + 2])
    if not indexes:
        return handles
    to_grid = Transformer.from_pipeline(metadata["transformation"]["pipeline"]).transform
    scale = metadata["drawing"]["grid_to_drawing_scale"]
    ox, oy = metadata["drawing"]["offset_xy"]
    tolerance = 0.005 / metadata["drawing"]["metres_per_unit"]
    for key, excluded in indexes.items():
        cad_layer = GROUPS[key][1][0]
        entities = [entity for entity in drawing.modelspace()
                    if entity.dxf.layer == cad_layer and entity.dxftype() == "LWPOLYLINE"]
        features = json.loads((folder / f"{key}.geojson").read_bytes())["features"]
        if max(excluded) >= len(features):
            raise ValueError("A selected map line is missing from this run.")
        trace_index = 0
        for index, feature in enumerate(features):
            geometry = shape(feature["geometry"])
            for points, closed in traces(geometry):
                if len(points) < 2:
                    continue
                if index in excluded:
                    if trace_index >= len(entities):
                        raise ValueError("Could not match a selected map line to the DXF.")
                    entity = entities[trace_index]
                    stored = entity.get_points("xy")
                    lons, lats = zip(*(point[:2] for point in points))
                    xs, ys = to_grid(lons, lats, errcheck=True)
                    expected = [(x * scale + ox, y * scale + oy) for x, y in zip(xs, ys)]
                    if (len(stored) != len(expected) or closed != entity.closed or any(
                            dist(a, b) > tolerance for a, b in zip(stored, expected))):
                        raise ValueError("Could not match a selected map line to the DXF.")
                    handles.add(entity.dxf.handle)
                trace_index += 1
        if trace_index != len(entities):
            raise ValueError("Map and DXF line counts differ for a selected layer.")
    return handles


def layer_catalog(drawing):
    counts = Counter(entity.dxf.layer for entity in drawing.modelspace())
    return [
        {"id": key, "label": label, "count": sum(counts[name] for name in names), "default": key in DEFAULT_LAYERS}
        for key, (label, names) in GROUPS.items()
    ]


def filtered_drawing(folder, keys, *, excluded_lines=()):
    if not keys or any(key not in GROUPS for key in keys):
        raise ValueError("Choose at least one available export layer.")
    drawing = ezdxf.readfile(folder / "da_drafting.dxf")
    catalog = {item["id"]: item["count"] for item in layer_catalog(drawing)}
    if any(not catalog[key] for key in keys):
        raise ValueError("A selected layer has no geometry in this run.")
    selected = {name for key in keys for name in GROUPS[key][1]}
    metadata = json.loads((folder / "cad_georeference.json").read_bytes())
    removed = _excluded_line_handles(folder, drawing, keys, excluded_lines, metadata)
    model = drawing.modelspace()
    for entity in list(model):
        if entity.dxf.layer not in selected or entity.dxf.handle in removed:
            model.delete_entity(entity)
    for layer in list(drawing.layers):
        name = layer.dxf.name
        if name not in selected and name not in {"0", "Defpoints"}:
            drawing.layers.remove(name)
    counts = {item["id"]: item["count"] for item in layer_catalog(drawing)}
    if not len(model):
        raise ValueError("Select at least one line or layer to export.")
    fit_model_view(drawing, 15 / metadata["drawing"]["metres_per_unit"])
    stream = StringIO()
    drawing.write(stream)
    byte_payload = stream.getvalue().encode(drawing.output_encoding, errors="dxfreplace")
    metadata["export_layers"] = [{"id": key, "name": GROUPS[key][0], "entities": counts[key]}
                                 for key in GROUPS if key in keys]
    if excluded_lines:
        metadata["excluded_map_lines"] = sorted(set(excluded_lines))
        metadata["excluded_entity_count"] = len(removed)
    metadata["source_dxf_sha256"] = metadata.get("dxf_sha256")
    metadata["dxf_sha256"] = sha256(byte_payload).hexdigest()
    metadata["source_validation"] = metadata.pop("validation", None)
    return byte_payload, metadata


def filtered_package(folder, dxf, metadata):
    buffer = BytesIO()
    with ZipFile(folder / "cad_autocad.zip") as source, ZipFile(buffer, "w", compression=ZIP_DEFLATED) as package:
        package.writestr("da_drafting.dxf", dxf)
        package.writestr("cad_georeference.json", json.dumps(metadata, indent=2, ensure_ascii=False) + "\n")
        for name in ("cad_base_point.kml", "AutoCAD Geolocation.txt"):
            package.writestr(name, source.read(name))
    return buffer.getvalue()
