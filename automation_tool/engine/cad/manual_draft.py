"""Rebuild the CAD drawing of a saved run from road lines an engineer edited by hand."""
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

import ezdxf
import geopandas as gpd
from shapely.geometry import LineString, Polygon

from engine.boundary.core import BoundaryError, is_lonlat, load_boundary
from engine.cad.crs import saved_cad_options, select_cad_crs
from engine.cad.drafting import CAD_LAYERS, PLAT_CAD_LAYERS, save_cad_export
from engine.cad.layer_export import DEFAULT_LAYERS, filtered_drawing, filtered_package, layer_catalog
from engine.sources.parcels.display import saved_parcel_lines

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
# Outlines and dimensions drawn in Smart Drafting. They come one by one, not as whole layers.
OBJECT_LAYERS = frozenset({"engineering_buildings", "boundary", "drafted_dimensions"})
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


def drafted_objects(submitted) -> dict[str, list[dict]]:
    """Validate edited outlines and dimensions, grouped by layer."""
    groups = {name: [] for name in sorted(OBJECT_LAYERS)}
    if submitted is None:
        return groups
    if not isinstance(submitted, list) or len(submitted) > MAX_LINES:
        raise BoundaryError("invalid_draft", "Drafted objects must be a list.", 400)
    for item in submitted:
        points = item.get("points") if isinstance(item, dict) else None
        if (not isinstance(item, dict) or item.get("layer") not in OBJECT_LAYERS or not isinstance(item.get("id"), str)
                or not isinstance(item.get("properties", {}), dict) or not isinstance(points, list)
                or not all(isinstance(point, list) and is_lonlat(point) for point in points)):
            raise BoundaryError("invalid_draft", "Every drafted object needs an id, a known layer and valid WGS84 points.", 400)
        if item.get("removed"):
            groups[item["layer"]].append({**item, "points": []})
            continue
        if item["layer"] == "drafted_dimensions":
            valid = len(points) in (2, 4)
        else:
            valid = len(points) >= 4 and points[0] == points[-1] and Polygon(points).is_valid
        if not valid:
            raise BoundaryError("invalid_draft", f"{item['id']} is not a closed outline or a dimension that can be drawn.", 400)
        groups[item["layer"]].append(item)
    return groups


def _with_outlines(saved, edited: list[dict]):
    """Saved outlines with the edited ones in their place. ``engineering_buildings:3`` is the third saved outline."""
    rows, outlines = [], []
    for _, row in saved.iterrows():
        for part in getattr(row.geometry, "geoms", [row.geometry]):
            rows.append({key: value for key, value in row.items() if key != "geometry"})
            outlines.append(part)
    for item in edited:
        name, _, number = item["id"].rpartition(":")
        index = int(number) - 1 if name == item["layer"] and number.isdigit() else None
        # A closed line keeps its arcs in the DXF. A polygon would not.
        arcs = item.get("properties", {}).get("corner_fit_arcs")
        shape = None if item.get("removed") else LineString(item["points"]) if arcs else Polygon(item["points"])
        if index is not None and 0 <= index < len(outlines):
            holes = getattr(outlines[index], "interiors", ())
            if shape is not None and shape.geom_type == "Polygon":
                shape = Polygon(shape.exterior, [hole for hole in holes if shape.contains(Polygon(hole))])
            outlines[index] = shape
            rows[index] = {**rows[index], "corner_fit_arcs": arcs}
        elif shape is not None:
            rows.append({**item.get("properties", {}), "corner_fit_arcs": arcs})
            outlines.append(shape)
    kept = [(row, outline) for row, outline in zip(rows, outlines) if outline is not None]
    return gpd.GeoDataFrame([row for row, _ in kept], geometry=[outline for _, outline in kept], crs=4326) if kept else _empty()


def build_manual_draft(folder: Path, edited_layers, drafting=None, *, all_layers=False) -> tuple[bytes, bytes, dict]:
    """Return the DXF, the AutoCAD package and a summary for a run with edited lines.

    ``drafting`` lists edited building outlines, a DA boundary and dimensions, when there are any.
    The drawing holds only ``DEFAULT_LAYERS``. ``all_layers`` adds every other layer the edits did not outdate, with
    the base point marker and notes.

    The saved run is never modified. The drawing reuses the run's coordinate system, units and
    base point, so the result opens at the same place as the original export.
    """
    if not isinstance(edited_layers, dict) or not edited_layers:
        raise BoundaryError("invalid_draft", "Send at least one edited line layer.", 400)
    unknown = sorted(set(edited_layers) - EDITABLE_LAYERS)
    if unknown:
        raise BoundaryError("invalid_draft", f"Layer {unknown[0]} cannot be edited.", 400)
    frames = {name: edited_layer(name, collection) for name, collection in edited_layers.items()}
    objects = drafted_objects(drafting)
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
    for name in CAD_LAYERS:
        if name != "boundary":
            layers[name] = frames[name] if name in frames else _saved_layer(folder, name)
    for name in PLAT_CAD_LAYERS:
        if name in frames:
            layers[name] = frames[name]
        elif (folder / f"{name}.geojson").is_file():
            layers[name] = _saved_layer(folder, name)
    if objects["engineering_buildings"]:
        layers["engineering_buildings"] = _with_outlines(layers["engineering_buildings"], objects["engineering_buildings"])
    if objects["boundary"] and objects["boundary"][-1]["points"]:
        # The drawing keeps the CRS and base point of the original boundary. Only the drawn outline changes.
        layers["boundary"] = boundary.to_crs(4326).iloc[[0]].set_geometry([Polygon(objects["boundary"][-1]["points"])], crs=4326)
    if any(not item.get("removed") for item in objects["drafted_dimensions"]):
        layers["drafted_dimensions"] = gpd.GeoDataFrame(
            geometry=[LineString(item["points"]) for item in objects["drafted_dimensions"] if not item.get("removed")], crs=4326)
    if all_layers and (folder / "reference_circle.geojson").is_file():
        layers["reference_circle"] = _saved_layer(folder, "reference_circle")
    if (folder / "parcels.geojson").is_file():
        layers["parcels"] = saved_parcel_lines(folder, layers["boundary"])
    omitted = [name for name, frame in layers.items() if len(frame) and
               (name in DERIVED_LAYERS if all_layers else name not in DEFAULT_LAYERS)]
    layers.update({name: _empty() for name in omitted})

    summary = {
        "edited_layers": {name: len(frame) for name, frame in sorted(frames.items())},
        "omitted_layers": sorted(omitted),
        **({"drafted_objects": {name: len(items) for name, items in objects.items() if items}} if any(objects.values()) else {}),
        "note": ("Layers computed from the original road edges were left out of this manual draft." if all_layers else
                 "This draft holds parcels with their house numbers, the DA boundary, ROW, BOC and edge of pavement with "
                 "their measurements, and lines and dimensions drawn by hand."),
    }
    with TemporaryDirectory() as scratch:
        output = Path(scratch)
        save_cad_export(output, layers, projection)
        if all_layers:
            dxf, archive = (output / "da_drafting.dxf").read_bytes(), (output / "cad_autocad.zip").read_bytes()
        else:
            # The full drawing has passed its checks. Now its marker, controls, notes and empty layers can go.
            drawn = {item["id"] for item in layer_catalog(ezdxf.readfile(output / "da_drafting.dxf")) if item["count"]}
            dxf, metadata = filtered_drawing(output, drawn & DEFAULT_LAYERS)
            archive = filtered_package(output, dxf, metadata)
    package = BytesIO(archive)
    with ZipFile(package, "a", compression=ZIP_DEFLATED) as files:
        files.writestr("manual_draft.json", json.dumps(summary, indent=2) + "\n")
    return dxf, package.getvalue(), summary
