"""Run the Phase 1 GIS extraction pipeline."""
import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import geopandas as gpd

from engine.boundary.core import BoundaryError, load_boundary
from engine.cad.crs import UNITS, metric_crs, select_cad_crs
from engine.common.exporter import export_geojson, export_graphml, write_json
from engine.pipeline.acquisition import fetch_areas
from engine.pipeline.engineering_export import save_engineering
from engine.pipeline.review import review_run
from engine.roads.network import network_layers
from engine.roads.processor import clip_features, geodesic_line_length, measure
from engine.sources.osm_fetcher import NETWORK_TYPES, configure_overpass
from engine.sources.overture import collect_supplemental, fetch_overture_drafting, processing_area


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--boundary", type=Path)
    inputs.add_argument("--review-from", type=Path)
    parser.add_argument("--output", type=Path, default=Path("output"))
    parser.add_argument("--network-type", choices=NETWORK_TYPES, default="all")
    parser.add_argument("--source", choices=("legacy", "osm", "overture"), default="legacy")
    parser.add_argument("--engineering-options", type=Path)
    parser.add_argument("--cad-options", type=Path, help="JSON with target CRS and CAD export settings")
    parser.add_argument("--target-crs", help="GIS coordinate system used in AutoCAD")
    parser.add_argument("--drawing-unit", choices=UNITS, help="Drawing unit used in AutoCAD")
    return parser


def main():
    args = build_parser().parse_args()
    report_path = args.output / "report.json"
    report = {"data_source": "OpenStreetMap", "network_type": args.network_type, "warnings": []}
    try:
        args.output.mkdir(parents=True, exist_ok=True)
        options = (json.loads(args.engineering_options.read_text(encoding="utf-8-sig"))
                   if args.engineering_options else None)
        if options is not None and not isinstance(options, dict):
            raise BoundaryError("invalid_engineering", "Engineering options must contain a JSON object.")
        cad = (json.loads(args.cad_options.read_text(encoding="utf-8-sig"))
               if args.cad_options else None)
        if cad is not None and not isinstance(cad, dict):
            raise BoundaryError("invalid_cad_options", "CAD options must contain a JSON object.")
        overrides = {key: value for key, value in (
            ("target_crs", args.target_crs), ("drawing_unit", args.drawing_unit)
        ) if value is not None}
        if args.review_from:
            if args.review_from.resolve() == args.output.resolve():
                raise ValueError("Choose a separate output directory for reviewed drawings")
            with TemporaryDirectory(dir=args.output) as temporary:
                staged = Path(temporary)
                projection = review_run(args.review_from, staged, options, cad, overrides)
                for artifact in staged.iterdir():
                    if artifact.name != "report.json":
                        artifact.replace(args.output / artifact.name)
                if not projection.options.get("reference_circle"):
                    (args.output / "reference_circle.geojson").unlink(missing_ok=True)
                (staged / "report.json").replace(report_path)
            return 0
        print("[1/5] Loading geographic boundary...", flush=True)
        boundary = load_boundary(args.boundary)
        report["boundary_geometry_type"] = boundary.geom_type.iloc[0]

        projection = select_cad_crs(boundary, {**(cad or {}), **overrides})
        crs = metric_crs(boundary)
        area = processing_area(boundary, crs)
        if args.source == "overture":
            report["data_source"] = "Overture Maps"
            roads, buildings, release = fetch_overture_drafting(area)
            graph = None
            report.update(
                retrieval_method="Overture GeoParquet via DuckDB", overture_release=release,
                network_status="not_requested", drafting_coverage="success" if len(roads) else "empty",
                source_coverage={
                    "overture_transportation": "retrieved" if len(roads) else "empty",
                    "overture_buildings": "retrieved" if len(buildings) else "empty",
                },
            )
            if args.network_type != "all":
                report["warnings"].append(
                    "Overture drafting includes all road segments. The network filter applies to the OSM routing graph."
                )
        else:
            configure_overpass()
            with TemporaryDirectory() as temporary:
                fetch_options = {"prefer_plat_xml": True} if (options or {}).get("plat_inputs") else {}
                roads, buildings, graph = fetch_areas(boundary, args.network_type, temporary, report, **fetch_options)
            report["source_coverage"] = {
                "osm_roads_and_buildings": "retrieved" if report["retrieval_method"] == "Overpass via OSMnx"
                else "potentially_incomplete",
                "osm_directed_graph": report["network_status"],
            }
        engineering_roads, engineering_buildings = roads, buildings
        if args.source == "legacy":
            engineering_roads, engineering_buildings = collect_supplemental(
                area, crs, roads, buildings, report,
                include_buildings=bool((options or {}).get("overture_buildings")),
            )
        print("[4/5] Clipping and exporting geometries...", flush=True)
        roads = clip_features(roads, boundary)
        buildings = clip_features(buildings, boundary)
        report.update(measure(boundary, roads, crs))
        report.update(road_feature_count=len(roads), building_feature_count=len(buildings))
        for label, frame in (("road", roads), ("building", buildings)):
            if frame.empty:
                warning = f"No {label} features inside the boundary."
                report["warnings"].append(warning)
                print(f"Warning: {warning}", flush=True)

        nodes = intersections = network_edges = gpd.GeoDataFrame(geometry=[], crs=4326)
        report.update(
            road_graph_node_count=None, directed_edge_count=None,
            intersection_candidate_count=None, mapped_physical_road_length_km=None,
        )
        if graph is not None:
            nodes, intersections, network_edges, physical = network_layers(graph, boundary)
            report.update(
                road_graph_node_count=graph.number_of_nodes(),
                directed_edge_count=graph.number_of_edges(),
                intersection_candidate_count=len(intersections),
                mapped_physical_road_length_km=float(
                    geodesic_line_length(physical) / 1e3
                ),
            )
            if network_edges.empty:
                report["warnings"].append("No street network edges inside the boundary.")
                if report["network_status"] == "success":
                    report["network_status"] = "empty"

        with TemporaryDirectory(dir=args.output) as temporary:
            staging = Path(temporary)
            export_geojson(staging / "boundary.geojson", boundary)
            export_geojson(staging / "roads.geojson", roads)
            export_geojson(staging / "buildings.geojson", buildings)
            export_geojson(staging / "road_nodes.geojson", nodes)
            export_geojson(staging / "intersections.geojson", intersections)
            export_geojson(staging / "road_edges.geojson", network_edges)
            if graph is not None:
                export_graphml(staging / "road_network.graphml", graph)
            export_geojson(staging / "engineering_road_inputs.geojson", engineering_roads)
            export_geojson(staging / "engineering_building_inputs.geojson", engineering_buildings)
            from engine.sources.parcels.service import save_run_parcels
            save_run_parcels(staging, boundary, report, options)
            print("[5/5] Generating map preview and report...", flush=True)
            save_engineering(staging, engineering_roads, engineering_buildings,
                              boundary, report, options, projection)
            report.update(status="success", timestamp=datetime.now(timezone.utc).isoformat())
            write_json(staging / "report.json", report)
            for artifact in staging.iterdir():
                if artifact.name != "report.json":
                    artifact.replace(args.output / artifact.name)
            if graph is None:
                (args.output / "road_network.graphml").unlink(missing_ok=True)
            if not projection.options.get("reference_circle"):
                (args.output / "reference_circle.geojson").unlink(missing_ok=True)
            (staging / "report.json").replace(report_path)
    except Exception as exc:
        print(f"Extraction failed: {exc}", file=sys.stderr)
        report.update(status="failure", error=str(exc),
                      timestamp=datetime.now(timezone.utc).isoformat())
        if isinstance(exc, BoundaryError):
            report["error_code"] = exc.code
        try:
            write_json(report_path, report)
        except OSError as report_error:
            print(f"Could not write failure report: {report_error}", file=sys.stderr)
        return 1

    print(f"{len(roads)} road features, {len(buildings)} buildings, "
          f"{report['mapped_road_line_length_km']:.3f} km of mapped road lines.")
    print(f"Outputs: {args.output.resolve()}")
    return 0
