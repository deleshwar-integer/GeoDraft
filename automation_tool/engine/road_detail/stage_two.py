"""Read a completed Stage 1 run and publish an independent Stage 2 result."""
import argparse
from os import getenv
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

from rasterio.errors import RasterioError
import requests
from shapely.geometry import mapping

from engine.boundary.core import load_boundary
from engine.cad.crs import metric_crs
from engine.common.exporter import write_json
from engine.road_detail.comparison import build_preview, compare_datasets, project_area, write_comparison_map
from engine.road_detail.providers import NaipProvider, import_geotiff

REVIEW_GSD_M = 0.35
SOURCE_ERRORS = (ValueError, OSError, RasterioError, requests.RequestException, KeyError)
PUBLIC_PROVIDERS = [
    {"name": "Nearmap", "status": "entitlement_unverified",
     "message": "Use an authorized GeoTIFF export for comparison."},
    {"name": "EagleView", "status": "entitlement_unverified",
     "message": "Use an authorized georeferenced export for comparison."},
]


def progress(message):
    print(f"[Stage 2] {message}", flush=True)


def _review_roads(source, output, dataset):
    from engine.road_detail.__main__ import DEFAULT_CONFIG, run

    checkpoint = getenv("ROAD_DETAIL_SAM2_CHECKPOINT")
    bundled_checkpoint = Path(sys.prefix) / "sam2.1_hiera_tiny.pt"
    if checkpoint is None and bundled_checkpoint.is_file():
        checkpoint = str(bundled_checkpoint)
    if getenv("ROAD_DETAIL_METHOD") == "opencv":
        checkpoint = None
    args = argparse.Namespace(
        run=source, extent=None, search_m=2.0, max_gsd_m=REVIEW_GSD_M, imagery_only=False,
        imagery_file=output / dataset["file"], imagery_date=dataset["capture_date"], approved_evidence=None,
        sam2_checkpoint=Path(checkpoint) if checkpoint else None,
        sam2_config=getenv("ROAD_DETAIL_SAM2_CONFIG") or DEFAULT_CONFIG, device=getenv("ROAD_DETAIL_SAM2_DEVICE", "cpu"),
    )
    with TemporaryDirectory(dir=output, prefix=".roads-") as temporary:
        destination = Path(temporary) / "result"
        destination.mkdir()
        count = run(args, destination)
        destination.rename(output / "roads")
    return count


def run_stage_two(source, output, imported=None, *, allow_import_analysis=False):
    boundary = load_boundary(source / "boundary.geojson")
    area = boundary.geometry.union_all()
    crs = metric_crs(boundary)
    padded = project_area(project_area(area, "EPSG:4326", crs).buffer(5), crs, "EPSG:4326")
    provider = NaipProvider()
    progress("Discovering public NAIP imagery for the completed DA.")
    providers = [*PUBLIC_PROVIDERS]
    datasets, candidates = [], []
    try:
        candidates = provider.discover(area)
    except SOURCE_ERRORS as exc:
        print(f"NAIP discovery: {type(exc).__name__}")
        naip = {"status": "unavailable", "message": "The public catalog could not be reached. Retry or import a GeoTIFF."}
    else:
        naip = {"status": "no_coverage", "message": "No public NAIP coverage found for this DA."}
        if candidates:
            naip = {"status": "discovered", "message": f"Found {len(candidates)} capture groups."}
    providers.insert(0, {"name": "USDA NAIP", **naip})
    if imported:
        progress("Validating the uploaded orthophoto.")
        path = output / "source_1.tif"
        try:
            provenance = import_geotiff(imported, padded, path)
            datasets.append(build_preview(path, area, crs, {
                "provider": "Uploaded GeoTIFF", "capture_date": None, "native_gsd_m": None,
                "provenance": provenance, "attribution": "", "road_analysis_allowed": allow_import_analysis,
            }))
            use = "Available for comparison and road-edge review." if allow_import_analysis else "Available for comparison."
            providers.append({"name": "Uploaded GeoTIFF", "status": "ready", "message": use})
        except SOURCE_ERRORS as exc:
            path.unlink(missing_ok=True)
            print(f"GeoTIFF import: {type(exc).__name__}")
            providers.append({"name": "Uploaded GeoTIFF", "status": "invalid",
                              "message": "Use an overlapping 8-bit GeoTIFF with a valid CRS and transform."})

    catalog = []
    for candidate in candidates:
        catalog.append({
            "capture_date": candidate.capture_date, "native_gsd_m": candidate.native_gsd_m,
            "item_ids": [item[0] for item in candidate.items],
            "footprint": mapping(candidate.footprint),
        })
    dates = set()
    for candidate in candidates[:8]:
        if len(datasets) >= 2:
            break
        if candidate.capture_date in dates:
            continue
        path = output / f"source_{len(datasets) + 1}.tif"
        progress(f"Reading native NAIP pixels from {candidate.capture_date}.")
        try:
            provenance = provider.acquire(candidate, padded, path)
            datasets.append(build_preview(path, area, crs, {
                "provider": "USDA NAIP", "capture_date": candidate.capture_date, "native_gsd_m": candidate.native_gsd_m,
                "provenance": provenance, "attribution": "USDA NAIP ? Microsoft Planetary Computer",
                "road_analysis_allowed": True,
            }))
            dates.add(candidate.capture_date)
        except SOURCE_ERRORS as exc:
            path.unlink(missing_ok=True)
            print(f"NAIP acquisition: {type(exc).__name__}")
    if dates:
        providers[0].update(status="ready", message=f"Acquired {len(dates)} public capture(s).")
    elif candidates:
        providers[0].update(status="acquisition_failed", message="Catalog matches exist. Use a smaller DA or import a GeoTIFF.")

    comparison = None
    if datasets:
        progress("Building the georeferenced imagery preview.")
        write_comparison_map(output, datasets, area)
        comparison = compare_datasets(output, datasets, area, crs)

    suitable = next((item for item in datasets if item["road_analysis_allowed"]
                     and item["coverage_fraction"] >= 0.8 and max(item["pixel_spacing_m"]) <= REVIEW_GSD_M
                     and (item["provider"] == "Uploaded GeoTIFF"
                          or (item["native_gsd_m"] is not None and item["native_gsd_m"] <= REVIEW_GSD_M))), None)
    if suitable:
        progress("Checking the pavement edges against the selected orthophoto.")
        try:
            count = _review_roads(source, output, suitable)
        except (*SOURCE_ERRORS, RuntimeError) as exc:
            print(f"Road-edge review: {exc}")
            road_review = {"status": "failed", "message": "Imagery is ready. Road-edge review failed. See the local log."}
        else:
            road_review = {"status": "ready", "source_file": suitable["file"], "candidate_sections": count,
                           "message": f"Road-edge review finished with {count} candidate sections."}
    elif datasets:
        road_review = {"status": "skipped", "message": "Imagery is ready. Road-edge review requires permitted imagery at "
                       "35 cm/pixel or finer with at least 80% valid DA coverage."}
    else:
        road_review = {"status": "skipped", "message": "No imagery is ready. Check provider status or upload a licensed GeoTIFF."}
    write_json(output / "stage2_report.json", {
        "stage": 2, "stage1_run": source.name, "datasets": datasets, "catalog": catalog, "providers": providers,
        "comparison": comparison, "road_review": road_review, "message": road_review["message"],
    })


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--imported", type=Path, help="GeoTIFF licensed for storage and comparison")
    parser.add_argument("--allow-import-analysis", action="store_true", help="The imported TIFF permits road-edge analysis")
    args = parser.parse_args()
    original, destination = args.run.resolve(), args.out.resolve()
    if destination.exists() or destination.is_relative_to(original):
        parser.error("Choose a new Stage 2 output folder outside the Stage 1 run.")
    with TemporaryDirectory(dir=destination.parent, prefix=".stage2-") as temporary:
        staging = Path(temporary) / "result"
        staging.mkdir()
        run_stage_two(original, staging, args.imported, allow_import_analysis=args.allow_import_analysis)
        staging.rename(destination)


if __name__ == "__main__":
    main()
