"""Review image-derived road-edge candidates against a completed DA run."""
import argparse
import json
from math import isfinite
from pathlib import Path
from tempfile import TemporaryDirectory
import time

import folium
import geopandas as gpd
import numpy as np
from pyproj import Transformer
from rasterio.errors import RasterioError
from rasterio.features import geometry_mask
from rasterio.transform import array_bounds
from rasterio.warp import calculate_default_transform, reproject, transform_bounds
import requests
from shapely import transform, union_all
from shapely.geometry import box

from engine.cad.crs import metric_crs
from engine.common.exporter import export_geojson, write_json
from engine.roads.geometry import line_parts
from engine.roads.evidence import load_evidence
from engine.road_detail.detect import edge_samples, evidence_segments, image_gradients
from engine.road_detail.contours import pavement_boundaries
from engine.road_detail.imagery import discover_services, fetch_geotiff, read_area, save_raster
from engine.road_detail.sam_poc import DEFAULT_CONFIG, guided_roads, is_pavement_road, write_mask
from engine.road_detail.sam_segment import load_predictor, segment_roads


def save_preview(output, raster, review_wgs84, baseline, candidates, uncertain, mask, approved):
    rgb, valid, affine, crs, _ = raster
    height, width = valid.shape
    target, cols, rows = calculate_default_transform(
        crs, "EPSG:3857", width, height, *array_bounds(height, width, affine),
        dst_width=width, dst_height=height,
    )
    rgba = np.zeros((4, rows, cols), dtype=np.uint8)
    reproject(np.vstack((rgb, valid[None] * np.uint8(255))), rgba, src_transform=affine,
              dst_transform=target, src_crs=crs, dst_crs="EPSG:3857")
    west, south, east, north = transform_bounds(3857, 4326, *array_bounds(rows, cols, target))
    preview = folium.Map(tiles=None, prefer_canvas=True, control_scale=True, max_zoom=24)
    folium.raster_layers.ImageOverlay(rgba.transpose(1, 2, 0), [[south, west], [north, east]],
                                     name="Source orthophoto", overlay=True).add_to(preview)
    if mask is not None:
        overlay = np.zeros((4, rows, cols), dtype=np.uint8)
        projected_mask = overlay[3]
        reproject((mask * 110).astype(np.uint8), projected_mask, src_transform=affine,
                  dst_transform=target, src_crs=crs, dst_crs="EPSG:3857")
        overlay[1] = 220
        folium.raster_layers.ImageOverlay(overlay.transpose(1, 2, 0), [[south, west], [north, east]],
                                         name="SAM 2 road surface", show=False).add_to(preview)
    for name, document, color, shown, fields in (
        ("Phase 1 modeled edges", baseline, "#94a3b8", False, []),
        ("Reviewed replacement edges", approved, "#bd77ff", True, []),
        ("Pavement edge candidates (review required)", candidates, "#1676d2", True,
         ["candidate_id", "road_id", "side", "median_shift_m", "status"]),
        ("Unresolved junctions and unsupported edges", uncertain, "#ff5454", False, ["road_id", "side", "reason"]),
    ):
        if document["features"]:
            folium.GeoJson(
                document, name=name, show=shown, smooth_factor=0,
                tooltip=folium.GeoJsonTooltip(fields=fields) if fields else None,
                style_function=lambda _, color=color: {"color": color, "weight": 1.5, "opacity": 0.9},
            ).add_to(preview)
    west, south, east, north = review_wgs84.bounds
    preview.fit_bounds([[south, west], [north, east]], max_zoom=21)
    folium.LayerControl(collapsed=False).add_to(preview)
    preview.save(str(output / "review.html"))


def run(args, output):
    started = time.perf_counter()
    boundary = gpd.read_file(args.run / "boundary.geojson").to_crs(4326)
    review_area = boundary.union_all()
    if args.extent:
        west, south, east, north = args.extent
        if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
            raise ValueError("Extent must be west south east north in WGS84 degrees.")
        review_area = review_area.intersection(box(west, south, east, north))
    if review_area.is_empty or review_area.area <= 0:
        raise ValueError("The requested extent does not overlap the saved DA.")
    screening = gpd.GeoSeries([review_area], crs=4326)
    crs = metric_crs(boundary)
    area_m = screening.to_crs(crs).iloc[0]
    # Include lateral context outside the review boundary without exporting edges there.
    image_bounds = gpd.GeoSeries([area_m.buffer(args.search_m + 2)], crs=crs).to_crs(4326).total_bounds
    imagery_only = getattr(args, "imagery_only", False)
    source = {"file": args.imagery_file.name} if args.imagery_file else {}
    raw = args.imagery_file
    if raw is None:
        with TemporaryDirectory(dir=output) as temporary:
            raw = Path(temporary) / "source.tif"
            if args.image_service:
                source = fetch_geotiff(args.image_service, tuple(image_bounds), raw)
                raster = read_area(raw, image_bounds, crs, color_required=imagery_only)
            else:
                failures = []
                for service in discover_services(tuple(screening.total_bounds)):
                    try:
                        source = fetch_geotiff(service, tuple(image_bounds), raw,
                                               max_gsd_m=args.max_gsd_m)
                        raster = read_area(raw, image_bounds, crs, color_required=imagery_only)
                        _, valid_pixels, raster_transform, image_crs, resolution = raster
                        bounds = transform_bounds(image_crs, 4326, *array_bounds(*valid_pixels.shape, raster_transform))
                        coverage = box(*bounds).intersection(review_area).area / review_area.area
                        if coverage < 0.8 or valid_pixels.mean() < 0.8 or max(resolution) > args.max_gsd_m:
                            raise ValueError("Raster coverage or resolution is insufficient.")
                    except (ValueError, KeyError, RasterioError, requests.RequestException) as exc:
                        failures.append(type(exc).__name__)
                    else:
                        break
                else:
                    raise ValueError("No suitable imagery was found for the selected DA."
                                     + (f" Provider attempts: {', '.join(failures)}." if failures else ""))
    else:
        raster = read_area(raw, image_bounds, crs, color_required=imagery_only)
    rgb, valid, affine, raster_crs, pixel_m = raster
    save_raster(output / "review_imagery.tif", rgb, valid, affine, raster_crs)

    if imagery_only:
        write_json(output / "imagery_metadata.json", {
            "source": source,
            "sampling_grid_m_per_pixel": pixel_m,
            "raster_crs": raster_crs.to_string(),
            "raster_affine": list(affine)[:6],
            "acquisition_date": args.imagery_date,
        })
        return 0

    to_raster = Transformer.from_crs(crs, raster_crs, always_xy=True)
    usable = max(pixel_m) <= args.max_gsd_m
    method = "sam2_road_surface_mask" if args.sam2_checkpoint else "guided_colour_gradient_ridge"
    surface_mask = None
    guides = []
    junctions = []
    if args.sam2_checkpoint and usable:
        guides = guided_roads(args.run, area_m, crs)
        if not guides:
            raise ValueError("No roads with an available width intersect the DA.")
        predictor, inference_mode = load_predictor(args.sam2_checkpoint, args.sam2_config, args.device)
        with inference_mode():
            surface_mask = segment_roads(rgb, valid, affine, to_raster, guides, predictor, junctions)
        image_area = transform(area_m, to_raster.transform, interleaved=False)
        inside = geometry_mask([image_area], out_shape=valid.shape, transform=affine, invert=True)
        write_mask(output / "road_surface_mask.tif", surface_mask, valid & inside, affine, raster_crs)
    gradients = image_gradients(rgb, valid) if usable and not args.sam2_checkpoint else None
    baseline, pavement, candidates, uncertain = [], [], [], []
    for side in ("left", "right"):
        roads = gpd.read_file(args.run / f"road_{side}_edges.geojson").to_crs(crs)
        for _, row in roads.iterrows():
            for line in line_parts(row.geometry.intersection(area_m)):
                tags = {"road_id": str(row.get("road_id", "")), "side": side}
                record = dict(tags, geometry=line)
                baseline.append(record)
                if not is_pavement_road(row):
                    continue
                pavement.append(record)
                if args.sam2_checkpoint:
                    continue
                result = (edge_samples(line, gradients, to_raster, ~affine, pixel_m, args.search_m)
                          if usable else None)
                candidate_count = len(candidates)
                for candidate, quality in evidence_segments(result, minimum_m=5):
                    candidate = candidate.simplify(max(pixel_m) * 0.8, preserve_topology=True)
                    for part in line_parts(candidate.intersection(area_m)):
                        if part.length >= 3:
                            candidates.append(dict(tags, **quality, method=method, geometry=part,
                                                   candidate_id=f"candidate_{len(candidates) + 1:04d}"))
                if len(candidates) == candidate_count:
                    uncertain.append(dict(tags, geometry=line, reason=(
                        "raster_coarser_than_review_limit" if not usable else "no_supported_continuous_ridge"
                    )))
                elif result is not None and not result[-1].all():
                    # Report that this search corridor contains gaps. The output is a review hint.
                    uncertain.append(dict(tags, geometry=line, reason="some_samples_lack_support"))

    if args.sam2_checkpoint:
        if surface_mask is not None:
            to_metric = Transformer.from_crs(raster_crs, crs, always_xy=True)
            connected = [item["geometry"] for item in junctions if item["connected"]]
            unresolved = [item["geometry"] for item in junctions if not item["connected"]]
            for line, tags in pavement_boundaries(surface_mask, valid, affine, to_metric, area_m,
                                                  guides, pavement, pixel_m, connected, unresolved):
                candidates.append(dict(tags, geometry=line, method=method,
                                       candidate_id=f"candidate_{len(candidates) + 1:04d}"))
        supported = union_all([row["geometry"] for row in candidates]).buffer(args.search_m + 1)
        for junction in junctions:
            if not junction["connected"]:
                uncertain.append({"road_id": "Junction", "side": "all approaches",
                                  "geometry": junction["geometry"].buffer(4).boundary,
                                  "reason": "junction_mask_did_not_connect_all_approaches"})
        for row in pavement:
            line = row["geometry"]
            if line.intersection(supported).length < 0.65 * line.length:
                uncertain.append(dict(row, reason="no_supported_pavement_boundary"))

    def export(filename, records):
        layer = (gpd.GeoDataFrame(records, crs=crs) if records
                 else gpd.GeoDataFrame(geometry=[], crs=crs))
        return export_geojson(output / filename, layer)

    baseline_geo = export("modeled_road_edges.geojson", baseline)
    candidates_geo = export("imagery_road_edge_candidates.geojson", candidates)
    uncertain_geo = export("qc_required.geojson", uncertain)
    preview_mask = surface_mask & inside if surface_mask is not None else None
    approved, coverage = [], []
    if args.approved_evidence:
        document = json.loads(args.approved_evidence.read_text(encoding="utf-8-sig"))
        approved_area, approved = load_evidence(document, crs, area_m)
        coverage = [{"status": "approved", "geometry": approved_area}]
    approved_geo = export("refined_road_edges.geojson", approved)
    export("refinement_coverage.geojson", coverage)
    save_preview(output, raster, review_area, baseline_geo, candidates_geo, uncertain_geo, preview_mask,
                 approved_geo)
    imagery = {
        "source": source,
        "raster_crs": raster_crs.to_string(),
        "raster_affine": list(affine)[:6],
        "sampling_grid_m_per_pixel": pixel_m,
        "valid_pixel_fraction": round(float(valid.mean()), 4),
        "acquisition_date": args.imagery_date,
        "review_extent_wgs84": list(review_area.bounds),
    }
    write_json(output / "imagery_metadata.json", imagery)
    report = {
        **imagery,
        "status": "review_required" if candidates else "no_candidates",
        "method": method,
        "model_config": args.sam2_config if args.sam2_checkpoint else None,
        "device": args.device if args.sam2_checkpoint else None,
        "road_surface_mask_written": surface_mask is not None,
        "approved_sections": len(approved),
        "phase_one_drawing_modified": False,
        "search_radius_m": args.search_m,
        "review_resolution_limit_m": args.max_gsd_m,
        "modeled_sections": len(baseline),
        "candidate_sections": len(candidates),
        "flagged_sections": len(uncertain),
        "junctions_checked": len(junctions),
        "fitted_curb_returns": sum(row.get("fitted_returns", 0) for row in candidates),
        "junctions_with_connected_mask": sum(item["connected"] for item in junctions),
        "ground_accuracy": "unverified",
        "elapsed_seconds": round(time.perf_counter() - started, 2),
    }
    write_json(output / "road_refinement_report.json", report)
    write_json(output / "road_detail_report.json", report)
    return len(candidates)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True, help="Completed Phase 1 output directory")
    parser.add_argument("--out", type=Path, required=True, help="New Phase 2 output directory")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--imagery-file", type=Path, help="8-bit georeferenced GeoTIFF")
    source.add_argument("--auto-imagery", action="store_true", help="Search the public catalog using the run boundary (default)")
    source.add_argument("--image-service", help="HTTPS ArcGIS ImageServer orthophoto URL")
    parser.add_argument("--imagery-only", action="store_true", help="Fetch imagery for visual review only")
    parser.add_argument("--imagery-date", help="Verified imagery capture date to record")
    parser.add_argument("--sam2-checkpoint", type=Path, help="Use SAM 2 with this local checkpoint")
    parser.add_argument("--sam2-config", default=DEFAULT_CONFIG)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--approved-evidence", type=Path, help="Reviewed edge lines and coverage GeoJSON")
    parser.add_argument("--extent", nargs=4, type=float, metavar=("WEST", "SOUTH", "EAST", "NORTH"))
    parser.add_argument("--search-m", type=float, default=2.0, help="Lateral search radius from each modeled edge")
    parser.add_argument("--max-gsd-m", type=float, default=0.35, help="Coarsest raster grid accepted for candidates")
    args = parser.parse_args()
    if not all(isfinite(value) and value > 0 for value in (args.search_m, args.max_gsd_m)):
        parser.error("Resolution and search radius must be positive and finite.")
    original, destination = args.run.resolve(), args.out.resolve()
    if destination.exists() or destination.is_relative_to(original):
        parser.error("Choose a new output directory outside the Phase 1 run.")
    if not destination.parent.is_dir():
        parser.error("Create the Phase 2 output parent directory first.")
    try:
        with TemporaryDirectory(dir=destination.parent, prefix=".road-detail-") as temporary:
            staging = Path(temporary) / "result"
            staging.mkdir()
            count = run(args, staging)
            staging.rename(destination)
    except (ValueError, OSError, KeyError, RasterioError, requests.RequestException, RuntimeError) as exc:
        parser.exit(1, f"Road detail failed: {exc}\n")
    if args.imagery_only:
        print("High-resolution imagery is ready for review.")
    else:
        print(f"{count} edge candidates for review. Open {destination / 'review.html'}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
