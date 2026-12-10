"""Run standalone SAM 2 segmentation using imagery for a user-selected DA."""
import argparse
from pathlib import Path

import geopandas as gpd
import numpy as np
from pyproj import Transformer
import rasterio

from engine.cad.crs import metric_crs
from engine.roads.geometry import line_parts
from engine.road_detail.imagery import read_area
from engine.road_detail.sam_segment import load_predictor, segment_roads


DEFAULT_CONFIG = "configs/sam2.1/sam2.1_hiera_t.yaml"


def is_pavement_road(feature):
    return feature.get("highway") not in {
        "footway", "path", "steps", "cycleway", "bridleway", "corridor",
    }


def guided_roads(run_folder, area, crs):
    data = gpd.read_file(run_folder / "road_centerlines.geojson").to_crs(crs)
    roads = []
    for _, feature in data.iterrows():
        width = feature.get("width_m")
        if not is_pavement_road(feature) or width is None or not np.isfinite(width) or not 0.5 <= width <= 60:
            continue
        for line in line_parts(feature.geometry.intersection(area)):
            roads.append((line, float(width)))
    return roads


def write_mask(path, mask, valid, affine, crs):
    # 0 = no predicted road, 1 = predicted road, 255 = no source data.
    values = np.where(valid, mask, 255).astype(np.uint8)
    with rasterio.open(path, "w", driver="GTiff", width=values.shape[1], height=values.shape[0],
                       count=1, dtype="uint8", nodata=255, transform=affine, crs=crs,
                       compress="deflate") as dataset:
        dataset.write(values, 1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", required=True, type=Path)
    parser.add_argument("--imagery-file", required=True, type=Path)
    parser.add_argument("--checkpoint", required=True, type=Path)
    parser.add_argument("--model-config", default=DEFAULT_CONFIG)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--out-mask", required=True, type=Path)
    args = parser.parse_args()
    if args.out_mask.exists() or args.out_mask.resolve().is_relative_to(args.run.resolve()):
        parser.error("Choose a new mask output outside the Phase 1 folder.")
    boundary = gpd.read_file(args.run / "boundary.geojson").to_crs(4326)
    crs = metric_crs(boundary)
    area = boundary.to_crs(crs).union_all()
    bounds = gpd.GeoSeries([area.buffer(5)], crs=crs).to_crs(4326).total_bounds
    rgb, valid, affine, image_crs, _ = read_area(args.imagery_file, bounds, crs)
    roads = guided_roads(args.run, area, crs)
    if not roads:
        parser.error("No roads with an available width intersect the DA.")
    predictor, inference_mode = load_predictor(args.checkpoint, args.model_config, args.device)
    with inference_mode():
        mask = segment_roads(rgb, valid, affine, Transformer.from_crs(crs, image_crs, always_xy=True),
                             roads, predictor)
    write_mask(args.out_mask, mask, valid, affine, image_crs)
    print(f"SAM 2 candidate mask written to {args.out_mask}. Predicted road pixels: {mask.sum()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
