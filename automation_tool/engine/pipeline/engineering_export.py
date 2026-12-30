"""Build the engineering layers and write the CAD export, preview and report fields."""
import json

import geopandas as gpd

from engine.cad.crs import reference_circle
from engine.cad.drafting import drafting_points, save_cad_export
from engine.common.exporter import export_geojson, write_json
from engine.engineering.layers import build_engineering
from engine.plat.run import build_plat_run_layers
from engine.roads.curve_review import curve_features, review_points
from engine.roads.evidence import find_sources
from engine.visualization.preview import save_preview


def save_engineering(staging, roads, buildings, boundary, report, options, projection):
    def document(name):
        return json.loads((staging / f"{name}.geojson").read_text(encoding="utf-8"))

    cache_path = staging / "engineering_geometry_cache.json"
    cache = json.loads(cache_path.read_text(encoding="utf-8")) if cache_path.is_file() else {}
    base_lines = []
    layers, measurements = build_engineering(
        roads, boundary, report["metric_crs"], options=options,
        coverage=report.get("drafting_coverage", report["network_status"]), buildings=buildings,
        source_coverage=report["source_coverage"], geometry_cache=cache, base_lines=base_lines,
    )
    if plat := (options or {}).get("plat_inputs"):
        parcel_file = next((staging / name for name in ("parcel_source.geojson", "parcels.geojson")
                            if (staging / name).is_file()), None)
        parcel_features = json.loads(parcel_file.read_text(encoding="utf-8"))["features"] if parcel_file else []
        parcel_frame = gpd.GeoDataFrame.from_features(parcel_features, crs=4326) if parcel_features else None
        preview, coverage = build_plat_run_layers(
            plat, roads, boundary, report["metric_crs"],
            report.get("data_source", "extracted centerlines"),
            alignment_controls=(options or {}).get("boc_alignment_controls"),
            alignment_shifts=(options or {}).get("boc_fixed_shifts"),
            alignment_profiles=(options or {}).get("boc_reference_profiles"),
            parcels=parcel_frame,
        )
        if "parcel_row_shift" in coverage:
            report["parcel_row_shift"] = coverage.pop("parcel_row_shift")
        if "boc_alignment" in coverage:
            report["boc_alignment"] = coverage.pop("boc_alignment")
            report["boc_parent_run"] = options.get("boc_parent_run")
            if detection := options.get("boc_auto_detection"):
                report["boc_auto_detection"] = detection
            if review := options.get("imagery_reference_review"):
                report["imagery_reference_review"] = review
                sections = options["boc_reference_profiles"]
                write_json(staging / "imagery_reference_support.geojson", {
                    "type": "FeatureCollection", "features": [
                        {"type": "Feature", "geometry": geometry,
                         "properties": {"segment_id": section["segment_id"], "road_id": section["road_id"]}}
                        for section in sections for geometry in section["corrected_boc"]
                    ],
                })
        layers.update(preview)
        report["plat_layers"] = coverage
    layers["drafting_points"] = drafting_points(layers, report["metric_crs"])
    station_inputs = (options or {}).get("station_measurements", {})
    baseline = (gpd.GeoDataFrame(base_lines, crs=report["metric_crs"]) if base_lines
                else gpd.GeoDataFrame(geometry=[], crs=report["metric_crs"]))
    checkpoints = review_points(baseline)
    if not checkpoints.empty:
        checkpoints["measurement"] = checkpoints["checkpoint_id"].map(station_inputs)
    layers["review_points"] = checkpoints
    report["measurement_checkpoints"] = len(checkpoints)
    report["filled_checkpoints"] = len(station_inputs)
    layers["review_curves"] = curve_features((options or {}).get("review_curves", {}), projection)
    base_point = boundary["cad_base_point"].iloc[0]
    if projection.options.get("reference_circle"):
        layers["reference_circle"] = gpd.GeoDataFrame(
            geometry=[reference_circle(base_point)], crs=4326)
    parcel_path = staging / "parcels.geojson"
    source_parcels = staging / "parcel_source.geojson"
    if parcel_path.is_file() or source_parcels.is_file():
        from engine.sources.parcels.display import parcel_lines
        if not source_parcels.is_file():
            source_parcels.write_bytes(parcel_path.read_bytes())
        features = json.loads(source_parcels.read_text(encoding="utf-8"))["features"]
        source_frame = (gpd.GeoDataFrame.from_features(features, crs=4326) if features
                        else gpd.GeoDataFrame(geometry=[], crs=4326))
        layers["parcels"] = parcel_lines(source_frame, boundary)
        export_geojson(staging / "parcel_original.geojson", layers["parcels"])
        if layers["parcels"].empty:
            report["parcel_row_alignment"] = {
                "status": "normal_without_parcels", "aligned_frontages": 0,
                "reason": "No parcel edges available. Standard ROW, BOC, EOC and measurements retained; parcel alignment skipped."}
        else:
            from engine.sources.parcels.frontage import align_frontages
            # Same centerline rule as the saved-run display, so the parcels saved here are exactly what it shows.
            centerlines = layers.get("plat_boc_centerlines")
            if centerlines is None or centerlines.empty:
                centerlines = layers.get("road_centerlines")
            layers["parcels"], report["parcel_row_alignment"] = align_frontages(
                layers["parcels"], layers.get("plat_row_edges"), boundary,
                source_parcels=source_frame, road_centerlines=centerlines)
            if report["parcel_row_alignment"]["status"] != "review_required":
                report["warnings"].append("Parcel/ROW alignment: " + report["parcel_row_alignment"].get("reason", "No clear frontage match; original edges retained."))
        report.get("parcels", report.get("regrid", {}))["displayed_boundary_count"] = len(layers["parcels"])
        from engine.sources.parcels.display import logic_version
        # Lets the workbench serve parcels.geojson as saved instead of trimming the parcels again on every open.
        report["parcel_display"] = {"logic_version": logic_version()}
    metadata = save_cad_export(staging, {**layers, "boundary": boundary}, projection)
    write_json(staging / "engineering_options.json", options or {})
    report["cad_base_point"] = metadata["base_point"]
    report["cad_coordinate_system"] = {key: metadata[key] for key in (
        "source_crs", "boundary_input_crs", "selected", "selection", "drawing", "warnings",
    )}
    report["cad_validation"] = {key: metadata["validation"][key] for key in (
        "numerical_transformation", "cad_entity_coordinates", "autocad_geolocation", "source_data_accuracy",
    )}
    report["drafting_point_count"] = len(layers["drafting_points"])
    report["observed_road_edge_count"] = len(layers["observed_road_edges"])
    if not station_inputs and (options or {}).get("find_road_edge_sources") is True and "road_edge_sources" not in report:
        print("Searching the ArcGIS public catalog for road edge and imagery sources...", flush=True)
        report["road_edge_sources"] = find_sources(boundary)
    write_json(cache_path, cache)
    docs = {name: export_geojson(staging / f"{name}.geojson", frame)
            for name, frame in layers.items()}
    write_json(staging / "road_measurements.json", measurements)
    report["engineering_review_flag_count"] = len(measurements["review_flags"])
    save_preview(staging / "preview.html", boundary.total_bounds,
                 document("boundary"), document("roads"), document("buildings"),
                 nodes=document("road_nodes"), intersections=document("intersections"),
                 engineering=docs, base_point=base_point, drawing_unit=projection.drawing_unit)
