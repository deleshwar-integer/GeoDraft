"""Regenerate the drawings of a saved run from its stored evidence."""
from datetime import datetime, timezone
import json
from shutil import copyfile

import geopandas as gpd

from engine.boundary.core import load_boundary
from engine.cad.crs import saved_cad_options, select_cad_crs
from engine.common.exporter import export_geojson, write_json
from engine.pipeline.engineering_export import save_engineering


def review_run(source, staging, options, cad, overrides):
    report = json.loads((source / "report.json").read_text(encoding="utf-8"))
    report.setdefault("source_coverage", {"osm_directed_graph": report.get("network_status", "unknown"),
                                          "overture_transportation": "not_recorded"})
    for name in ("boundary.geojson", "roads.geojson", "buildings.geojson", "road_nodes.geojson",
                 "intersections.geojson", "road_edges.geojson", "road_network.graphml",
                 "engineering_road_inputs.geojson", "engineering_building_inputs.geojson",
                 "engineering_geometry_cache.json", "parcels.geojson", "parcel_source.geojson", "parcel_original.geojson"):
        if (source / name).is_file():
            copyfile(source / name, staging / name)

    def evidence(kind):
        path = staging / f"engineering_{kind}_inputs.geojson"
        if not path.is_file():
            copyfile(staging / f"{kind}s.geojson", path)
        features = json.loads(path.read_text(encoding="utf-8"))["features"]
        return (gpd.GeoDataFrame.from_features(features, crs=4326) if features
                else gpd.GeoDataFrame(geometry=[], crs=4326))

    boundary = load_boundary(staging / "boundary.geojson")
    export_geojson(staging / "boundary.geojson", boundary)
    saved_cad = source / "cad_georeference.json"
    saved_options = source / "engineering_options.json"
    if cad is None and saved_cad.is_file():
        cad = saved_cad_options(saved_cad)
    if saved_options.is_file():
        saved_engineering = json.loads(saved_options.read_text(encoding="utf-8"))
        if options and "roads" in options:
            roads = saved_engineering.get("roads", {})
            options = {**options, "roads": {**roads, **{
                road_id: {**roads.get(road_id, {}), **correction}
                for road_id, correction in options["roads"].items()
            }}}
        options = {**saved_engineering, **(options or {})}
    if (options or {}).get("find_road_edge_sources") is not True:
        report.pop("road_edge_sources", None)
    elif any(source["status"] == "unavailable" for source in report.get("road_edge_sources", {}).values()):
        report.pop("road_edge_sources", None)
    projection = select_cad_crs(boundary, {**(cad or {}), **overrides})
    print("[5/5] Regenerating engineering drawings from saved evidence...", flush=True)
    save_engineering(staging, evidence("road"), evidence("building"),
                      boundary, report, options, projection)
    report.update(timestamp=datetime.now(timezone.utc).isoformat(), engineering_review=True)
    write_json(staging / "report.json", report)
    return projection
