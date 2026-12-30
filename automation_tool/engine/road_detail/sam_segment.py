"""Generate an experimental prompt-guided pavement mask on the source raster grid."""
from pathlib import Path

import numpy as np
from rasterio.features import geometry_mask
from rasterio.windows import Window, transform as window_transform
from shapely import transform
from shapely.ops import substring

from engine.road_detail.imagery import affine_xy
from engine.road_detail.junctions import connected_prediction, junction_windows


def load_predictor(checkpoint, config, device):
    if not Path(checkpoint).is_file():
        raise ValueError("SAM 2 requires a local model checkpoint.")
    try:
        import torch
        from sam2.build_sam import build_sam2
        from sam2.sam2_image_predictor import SAM2ImagePredictor
    except ImportError as exc:
        raise ValueError("SAM 2 dependencies are missing. Run `uv sync --group sam2` in automation_tool.") from exc
    if device == "cuda" and not torch.cuda.is_available():
        raise ValueError("CUDA is unavailable. Run SAM 2 with the CPU device.")
    model = build_sam2(config, str(checkpoint), device=device, apply_postprocessing=False)
    return SAM2ImagePredictor(model), torch.inference_mode


def segment_roads(rgb, valid, affine, to_raster, roads, predictor, junction_results=None):
    """Run overlapping road-guided crops and union connected, prompted masks."""
    image = np.ascontiguousarray(rgb.transpose(1, 2, 0))
    mask = np.zeros(valid.shape, dtype=bool)
    inverse = ~affine
    for line, width in roads:
        corridor_radius = width / 2 + 3
        for start in np.arange(0, line.length, 65):
            segment = substring(line, float(start), min(float(start) + 80, line.length))
            if segment.length < 1:
                continue
            corridor = transform(segment.buffer(corridor_radius), to_raster.transform, interleaved=False)
            coordinates = np.asarray(corridor.exterior.coords).T
            cols, rows = affine_xy(inverse, *coordinates)
            x0, y0 = max(0, int(np.floor(cols.min()))), max(0, int(np.floor(rows.min())))
            x1, y1 = min(valid.shape[1], int(np.ceil(cols.max()))), min(valid.shape[0], int(np.ceil(rows.max())))
            if x1 - x0 < 2 or y1 - y0 < 2:
                continue
            bounds = np.s_[y0:y1, x0:x1]
            prompts = []
            for fraction in (0.15, 0.35, 0.5, 0.65, 0.85):
                point = segment.interpolate(fraction, normalized=True)
                x, y = affine_xy(inverse, *to_raster.transform(point.x, point.y))
                if x0 <= x < x1 and y0 <= y < y1 and valid[int(y), int(x)]:
                    prompts.append((x - x0 - 0.5, y - y0 - 0.5))
            if not prompts:
                continue
            window = Window(x0, y0, x1 - x0, y1 - y0)
            inside = geometry_mask([corridor], out_shape=(y1-y0, x1-x0),
                                   transform=window_transform(window, affine), invert=True)
            points = np.array(prompts, dtype=np.float32)
            predictor.set_image(np.ascontiguousarray(image[bounds]))
            predictions, _, _ = predictor.predict(
                point_coords=points, point_labels=np.ones(len(points), dtype=np.int32),
                multimask_output=False,
            )
            predicted = predictions[0].astype(bool)
            clipped = predicted & inside & valid[bounds]
            # Reject masks truncated by the search corridor instead of drawing its outline.
            outside_count = np.count_nonzero(predicted & ~inside)
            if outside_count > 0.15 * np.count_nonzero(predicted):
                continue
            prompt_pixels = np.floor(points + 0.5).astype(int)
            if clipped[prompt_pixels[:, 1], prompt_pixels[:, 0]].mean() >= 0.8:
                mask[bounds] |= clipped
    for node, arms, guide, positives, negatives in junction_windows(roads):
        accepted = segment_junction(image, valid, affine, to_raster, predictor, mask, node, guide,
                                    positives, negatives)
        if junction_results is not None:
            junction_results.append({"geometry": node, "approaches": len(arms), "connected": accepted})
    return mask


def segment_junction(image, valid, affine, to_raster, predictor, mask, node, guide,
                     positive_points, negative_points):
    crop_area = transform(node.buffer(18), to_raster.transform, interleaved=False)
    guide = transform(guide, to_raster.transform, interleaved=False)
    inverse = ~affine
    columns, rows = affine_xy(inverse, *np.asarray(crop_area.exterior.coords).T)
    x0, x1 = max(0, int(np.floor(columns.min()))), min(valid.shape[1], int(np.ceil(columns.max())))
    y0, y1 = max(0, int(np.floor(rows.min()))), min(valid.shape[0], int(np.ceil(rows.max())))
    if x1 - x0 < 2 or y1 - y0 < 2:
        return False
    bounds = np.s_[y0:y1, x0:x1]

    def pixel_points(points):
        pixels = []
        for point in points:
            x, y = affine_xy(inverse, *to_raster.transform(point.x, point.y))
            if x0 <= x < x1 and y0 <= y < y1 and valid[int(y), int(x)]:
                pixels.append((x - x0 - .5, y - y0 - .5))
        return np.array(pixels, dtype=np.float32).reshape(-1, 2)

    positive = pixel_points(positive_points)
    negative = pixel_points(negative_points)
    if len(positive) != len(positive_points) or not negative.size:
        return False
    coords = np.vstack((positive, negative))
    labels = np.r_[np.ones(len(positive), dtype=np.int32), np.zeros(len(negative), dtype=np.int32)]
    predictor.set_image(np.ascontiguousarray(image[bounds]))
    predictions, scores, _ = predictor.predict(point_coords=coords, point_labels=labels, multimask_output=True)
    crop_affine = window_transform(Window(x0, y0, x1-x0, y1-y0), affine)
    inside = geometry_mask([guide], out_shape=valid[bounds].shape, transform=crop_affine, invert=True)
    pos_pixels = np.floor(positive + .5).astype(int)
    neg_pixels = np.floor(negative + .5).astype(int)
    center = transform(node.buffer(8), to_raster.transform, interleaved=False)
    replace = geometry_mask([center], out_shape=inside.shape, transform=crop_affine, invert=True)
    for choice in np.argsort(scores)[::-1]:
        candidate = connected_prediction(predictions[choice].astype(bool), inside, valid[bounds],
                                         pos_pixels, neg_pixels, evaluation=replace)
        if candidate is None:
            continue
        mask[bounds][replace] = candidate[replace]
        return True
    return False
