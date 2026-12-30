"""Connect an uploaded plat survey to a selected extraction boundary."""
from collections import defaultdict
import json
from pathlib import Path
import re

import geopandas as gpd
from shapely import get_parts
from shapely.geometry import Point, shape
from shapely.ops import substring

from engine.boc.alignment import align_boc_geometry
from engine.boundary.core import BoundaryError
from engine.roads.processor import _parts
from engine.plat.auto_preview import generate_preview, names_match
from engine.plat.corners import clean_corridors
from engine.plat.parcel_shift import shift_corridors_to_parcels

PLAT_EDGE_LAYERS = {"ROW": "plat_row_edges", "BOC": "plat_boc_edges", "EOC": "plat_eoc_edges"}
PLAT_POINT_LAYER = "plat_field_points"
PLAT_WIDTH_LAYER = "plat_width_dimensions"
PLAT_BOC_MIDPOINT_LAYER = "plat_boc_midpoints"


def extract_plat_input(runs, selection):
    if not isinstance(selection, dict):
        raise BoundaryError("invalid_plat_selection", "Choose a location from the uploaded plat survey.", 400)
    run = selection.get("run_id")
    selected = selection.get("field_ids")
    if (not isinstance(run, str) or not re.fullmatch(r"[a-f0-9]{32}", run)
            or not isinstance(selected, list) or not selected
            or any(type(item) is not int for item in selected)):
        raise BoundaryError("invalid_plat_selection", "Choose a location from the uploaded plat survey.", 400)
    folder = Path(runs) / run
    try:
        field = json.loads((folder / "field_observations.json").read_text(encoding="utf-8"))
        fids = set(selected)
        observations = [row for row in field["observations"] if row["fid"] in fids and "lon_lat" in row]
        if {row["fid"] for row in observations} != fids:
            raise ValueError("Selected field points were not found.")
        geometry = []
        validation_file = folder / "validation.json"
        if validation_file.is_file():
            validation = json.loads(validation_file.read_text(encoding="utf-8"))
            if validation["placement"]["status"] == "controls_passed" and not any(
                item["status"] != "match" for item in validation.get("joins", []) + validation.get("dimensions", [])
            ):
                overlay = json.loads((folder / "map.geojson").read_text(encoding="utf-8"))
                geometry = [feature for feature in overlay["features"]
                            if feature["properties"].get("feature") in PLAT_EDGE_LAYERS
                            and any(names_match(row["road"], feature["properties"]["road"]) is not None
                                    for row in observations if row.get("road"))]
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise BoundaryError("plat_selection_unavailable", "Could not load the selected survey location.", 400) from error
    return {"run_id": run, "field": {**field, "observations": observations}, "reviewed_edges": geometry}


def boc_centerline_coverage(references, edges, crs):
    """Keep mapped stations covered by at least one of the road's drawn BOC edges."""
    by_corridor = defaultdict(list)
    for feature, geometry in edges:
        props = feature["properties"]
        if props["feature"] == "BOC":
            for line in _parts(geometry, 1):
                by_corridor[props["corridor_id"]].extend(get_parts(line))

    records = []
    for ref in references:
        edges = by_corridor[ref["corridor_id"]]
        if not edges:
            continue
        projected = gpd.GeoSeries([ref["geometry"], *edges], crs=4326).to_crs(crs)
        axis, *sides = projected
        ranges = []
        for side in sides:
            start, end = sorted(axis.project(Point(side.coords[index])) for index in (0, -1))
            ranges.append((start, end))
        merged = []
        for start, end in sorted(ranges):
            if merged and start <= merged[-1][1] + .001:
                merged[-1][1] = max(end, merged[-1][1])
            else:
                merged.append([start, end])
        for start, end in merged:
            if end - start > .001:
                records.append({"road": ref["road"], "reference": ref["reference"],
                                "geometry": substring(axis, start, end)})
    return records


def build_plat_run_layers(plat, roads, boundary, crs, source, *, alignment_controls=None,
                          alignment_shifts=None, alignment_profiles=None, parcels=None):
    field = plat["field"]
    original = field["observations"]
    mask = boundary.to_crs(4326).union_all()
    observations = [row for row in original if mask.covers(Point(row["lon_lat"]))]
    dimensions, boc_lines = [], []
    shapes, coverage = generate_preview(
        {**field, "observations": observations}, None, None, reference_roads=roads,
        reference_source=source, full_length=True, dimensions=dimensions, boc_lines=boc_lines,
    )
    adjusted = []
    for feature in plat["reviewed_edges"]:
        adjusted.append({**feature, "properties": {**feature["properties"], "status": "reviewed_with_controls"}})
    estimates = [feature for feature in shapes if feature["properties"]["feature"] in PLAT_EDGE_LAYERS]
    point_features = [feature for feature in shapes if feature["properties"]["feature"] == "boc_midpoint"]
    # Parcels are surveyed positions: move each road's whole corridor rigidly onto its parcel frontage first, so
    # the engineer's later alignment and the junction cleanup start from the parcel-aligned corridor.
    if parcels is not None:
        coverage["parcel_row_shift"] = shift_corridors_to_parcels(
            estimates, boc_lines, dimensions, point_features, parcels, crs)
    if alignment_profiles:
        from engine.imagery_reference.rebuild import rebuild_reference

        coverage["boc_alignment"] = rebuild_reference(
            estimates, boc_lines, dimensions, point_features, crs, alignment_profiles)
    elif alignment_controls or alignment_shifts:
        coverage["boc_alignment"] = align_boc_geometry(
            estimates, boc_lines, dimensions, point_features, crs, alignment_controls, shifts=alignment_shifts)
    cleaned, arcs, endpoints = clean_corridors(estimates, crs, mask)
    combined = [*cleaned, *((feature, shape(feature["geometry"])) for feature in [*point_features, *adjusted])]
    kinds = {feature: [] for feature in PLAT_EDGE_LAYERS}
    midpoints = []
    for feature, line in combined:
        props = feature["properties"]
        if props["feature"] == "boc_midpoint":
            if mask.covers(line):
                midpoints.append({**props, "geometry": line})
            continue
        for piece in _parts(line.intersection(mask), 1):
            kinds[props["feature"]].append({
                "geometry": piece, "road": props["road"], "edge_type": props["feature"],
                "position_status": props["status"],
                "reference": props.get("map_reference") or "Reviewed plat with survey controls",
                "side": props.get("side"), "input_unit": props.get("unit"),
                "field_fids": ",".join(map(str, props.get("field_fids", []))),
                "width_model": props.get("width_model") or "Reviewed plat geometry",
            })
    frames = {PLAT_EDGE_LAYERS[feature]: gpd.GeoDataFrame(
        rows, geometry="geometry", crs=4326).to_crs(crs)
        for feature, rows in kinds.items() if rows}
    for frame in frames.values():
        frame["length_m"] = frame.geometry.length.round(3)
    for key, records in (("plat_corner_arcs", arcs), ("plat_arc_endpoints", endpoints)):
        if records:
            frames[key] = gpd.GeoDataFrame(records, geometry="geometry", crs=crs)
    boc_lines = boc_centerline_coverage(boc_lines, cleaned, crs)
    boc_lines = gpd.GeoDataFrame(boc_lines, geometry="geometry", crs=crs) if boc_lines else (
        gpd.GeoDataFrame(geometry=[], crs=crs))
    frames["plat_boc_centerlines"] = boc_lines.clip(boundary.to_crs(crs), keep_geom_type=True)
    frames["plat_boc_centerlines"].reset_index(drop=True, inplace=True)
    if midpoints:
        frames[PLAT_BOC_MIDPOINT_LAYER] = gpd.GeoDataFrame(midpoints, geometry="geometry", crs=4326).to_crs(crs)
    if observations:
        frames[PLAT_POINT_LAYER] = gpd.GeoDataFrame([
            {"geometry": Point(row["lon_lat"]), "road": row.get("road") or "", "fid": row["fid"],
             "latitude": row["lon_lat"][1], "longitude": row["lon_lat"][0], "unit": field["unit"],
             **{key: row.get(key) for key in ("row_width", "boc_width", "eoc_width")}}
            for row in observations
        ], geometry="geometry", crs=4326).to_crs(crs)
    dimensions = [row for row in dimensions if mask.covers(row["geometry"])]
    if dimensions:
        frames[PLAT_WIDTH_LAYER] = gpd.GeoDataFrame(dimensions, geometry="geometry", crs=4326).to_crs(crs)
    for feature, layer in coverage["layers"].items():
        layer["segments"] = len(kinds[feature])
        layer["width_dimensions"] = sum(row["edge_type"] == feature for row in dimensions)
    return frames, {**coverage, "run_id": plat["run_id"], "field_points_selected": len(original),
                    "outside_da": len(original) - len(observations)}

