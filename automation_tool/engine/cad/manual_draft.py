"""Rebuild the CAD drawing of a saved run from road lines an engineer edited by hand."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

import geopandas as gpd
from shapely.geometry import LineString

from engine.boundary.core import BoundaryError, is_lonlat, load_boundary
from engine.cad.crs import saved_cad_options, select_cad_crs
from engine.cad.drafting import CAD_LAYERS, PLAT_CAD_LAYERS, save_cad_export

# The map editor changes these line layers. Engineer-drawn lines belong to observed_road_edges.
EDITABLE_LAYERS = frozenset({
    "road_centerlines", "road_left_edges", "road_right_edges", "observed_road_edges",
    "plat_boc_edges", "plat_row_edges", "plat_eoc_edges", "plat_boc_centerlines",
})
# These layers are computed from the original edges. After a manual edit they no longer match
# the drawing, so the manual draft leaves them out instead of exporting stale geometry.
DERIVED_LAYERS = frozenset({
    "road_surfaces", "road_junctions", "road_dimensions", "drafting_points", "review_flags",
})
MAX_LINES = 20_000
MAX_POINTS = 500_000


def _empty():
    return gpd.GeoDataFrame(geometry=[], crs=4326)


def _saved_layer(folder: Path, name: str):
    path = folder / f"{name}.geojson"
    if not path.is_file():
        return _empty()
    features = json.loads(path.read_text(encoding="utf-8"))["features"]
    return gpd.GeoDataFrame.from_features(features, crs=4326) if features else _empty()


def edited_layer(name: str, collection) -> gpd.GeoDataFrame:
    """Validate one edited FeatureCollection of WGS84 LineStrings."""
    if not isinstance(collection, dict) or not isinstance(collection.get("features"), list):
        raise BoundaryError("invalid_draft", f"Layer {name} must be a GeoJSON FeatureCollection.", 400)
    lines, rows = [], []
    for feature in collection["features"]:
        geometry = feature.get("geometry") if isinstance(feature, dict) else None
        if not isinstance(geometry, dict) or geometry.get("type") != "LineString":
            raise BoundaryError("invalid_draft", f"Layer {name} accepts LineString features only.", 400)
        points = geometry.get("coordinates")
        if (not isinstance(points, list) or len(points) < 2
                or not all(isinstance(point, list) and is_lonlat(point[:2]) for point in points)):
            raise BoundaryError(
                "invalid_draft", f"Layer {name} has a line with fewer than two valid WGS84 points.", 400)
        lines.append(LineString([point[:2] for point in points]))
        properties = feature.get("properties")
        rows.append(properties if isinstance(properties, dict) else {})
    return gpd.GeoDataFrame(rows, geometry=lines, crs=4326) if lines else _empty()


def build_manual_draft(folder: Path, edited_layers) -> tuple[bytes, bytes, dict]:
    """Return the DXF, the AutoCAD package and a summary for a run with edited lines.

    The saved run is never modified. The drawing reuses the run's coordinate system, units and
    base point, so the result opens at the same place as the original export.
    """
    if not isinstance(edited_layers, dict) or not edited_layers:
        raise BoundaryError("invalid_draft", "Send at least one edited line layer.", 400)
    unknown = sorted(set(edited_layers) - EDITABLE_LAYERS)
    if unknown:
        raise BoundaryError("invalid_draft", f"Layer {unknown[0]} cannot be edited.", 400)
    frames = {name: edited_layer(name, collection) for name, collection in edited_layers.items()}
    line_count = sum(len(frame) for frame in frames.values())
    point_count = sum(len(line.coords) for frame in frames.values() for line in frame.geometry)
    if line_count > MAX_LINES or point_count > MAX_POINTS:
        raise BoundaryError("draft_too_large", "The edited draft has too many lines or points.", 413)

    georeference = folder / "cad_georeference.json"
    if not (folder / "boundary.geojson").is_file() or not georeference.is_file():
        raise BoundaryError("invalid_review_run", "Drafting run not found.", 404)
    boundary = load_boundary(folder / "boundary.geojson")
    projection = select_cad_crs(boundary, saved_cad_options(georeference))

    layers = {"boundary": boundary}
    omitted = []
    for name in CAD_LAYERS:
        if name == "boundary":
            continue
        if name in frames:
            layers[name] = frames[name]
        elif name in DERIVED_LAYERS:
            layers[name] = _empty()
            if _saved_layer(folder, name).shape[0]:
                omitted.append(name)
        else:
            layers[name] = _saved_layer(folder, name)
    for name in PLAT_CAD_LAYERS:
        if name in frames:
            layers[name] = frames[name]
        elif (folder / f"{name}.geojson").is_file():
            layers[name] = _saved_layer(folder, name)
    if (folder / "reference_circle.geojson").is_file():
        layers["reference_circle"] = _saved_layer(folder, "reference_circle")

    summary = {
        "edited_layers": {name: len(frame) for name, frame in sorted(frames.items())},
        "omitted_layers": sorted(omitted),
        "note": "Layers computed from the original road edges were left out of this manual draft.",
    }
    with TemporaryDirectory() as scratch:
        output = Path(scratch)
        save_cad_export(output, layers, projection)
        with ZipFile(output / "cad_autocad.zip", "a", compression=ZIP_DEFLATED) as package:
            package.writestr("manual_draft.json", json.dumps(summary, indent=2) + "\n")
        return (output / "da_drafting.dxf").read_bytes(), (output / "cad_autocad.zip").read_bytes(), summary
