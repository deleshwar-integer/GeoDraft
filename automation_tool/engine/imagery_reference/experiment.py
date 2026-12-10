"""Collect geographic evidence and station diagnostics for subpixel tracking."""
from collections import OrderedDict
from dataclasses import dataclass

import cv2
import numpy as np
from pyproj import Transformer
from shapely.geometry import Point

from engine.road_detail.imagery import affine_xy

from engine.imagery_reference.optimizer import as_geo, feature, reference_layers


MODEL_BLOCKER = "No research model passed the inference gate. Using classical native subpixel tracking."


def collect(strip, rows, geographic):
    features = [item for item in reference_layers(strip, rows, geographic)["features"]
                if item["properties"]["kind"] != "pixel_candidate"]
    stations = []
    for row in rows:
        column = row["column"]
        station = float(strip.stations[column])
        if not strip.window.start <= station <= strip.window.end:
            continue
        pair = row["pair"]
        selected = (pair.right, pair.left) if pair else (None, None)
        fields = {"station_m": station, "road_id": strip.window.road, "axis_part": strip.window.part,
                  "reason": row["reason"], "shift_m": pair.shift_m if pair else None}
        details = []
        candidates = row.get("native_candidates", [])
        for side, edge in zip(("right", "left"), selected):
            options = [item for item in candidates if item["side"] == side]
            if options:
                chosen = next((item for item in options if edge and item["reason"] is None and
                               item.get("refined_offset_m") == edge.offset_m), options[0])
                for option in [chosen, *(item for item in options if item is not chosen)]:
                    record = option.copy()
                    if "projected_xy" in record:
                        record["longitude_latitude"] = list(geographic.transform(*record["projected_xy"]))
                    details.append(record)
            if edge:
                location = as_geo(Point(strip.ground(column, edge.offset_m)), geographic)
                features.append(feature("paired_point", location, strip.window.id, **fields,
                                        side=side, quality=edge.score, interpretation=edge.interpretation))
        for item in candidates:
            if "projected_xy" in item and item["reason"] is None:
                location = as_geo(Point(item["projected_xy"]), geographic)
                features.append(feature("subpixel_point", location, strip.window.id, **fields,
                                        side=item["side"], interpretation=item["interpretation"],
                                        uncertainty_px=item["uncertainty_px"], quality=item["quality"]))
        stations.append({**fields, "station_id": f"{strip.window.id}:{column}", "candidates": details})
    return features, {"id": strip.window.id, "road_id": strip.window.road, "stations": stations}


@dataclass(frozen=True)
class PreviewGrid:
    """The yellow-box extent as a north-up Web Mercator pixel grid shared by every comparison image."""
    west: float
    south: float
    east: float
    north: float
    columns: int
    rows: int

    def centers(self):
        x = self.west + (np.arange(self.columns) + .5)*(self.east-self.west)/self.columns
        y = self.north - (np.arange(self.rows) + .5)*(self.north-self.south)/self.rows
        return x, y


def preview_grid(geographic_bounds, max_dimension=620):
    west, south, east, north = Transformer.from_crs(4326, 3857, always_xy=True).transform_bounds(
        *geographic_bounds)
    width, height = east-west, north-south
    if not np.isfinite((west, south, east, north)).all() or width <= 0 or height <= 0:
        return None
    scale = max_dimension / max(width, height)
    return PreviewGrid(west, south, east, north, max(1, round(width*scale)), max(1, round(height*scale)))


def resample_patch(patch, grid):
    """Resample native pixels and their validity mask onto the shared preview grid."""
    xx, yy = Transformer.from_crs(3857, patch.crs, always_xy=True).transform(*np.meshgrid(*grid.centers()))
    column, row = affine_xy(~patch.affine, xx, yy)
    px, py = (column-.5).astype(np.float32), (row-.5).astype(np.float32)
    rgb = cv2.remap(patch.rgb, px, py, cv2.INTER_LINEAR)
    valid = cv2.remap(patch.valid.astype(np.uint8), px, py, cv2.INTER_NEAREST)
    return rgb, valid.astype(bool)


def footprint_preview(patch, max_dimension=620):
    """Render the yellow-box extent north up, in the same projection as the map."""
    if patch.metadata["permissions"].get("visualization") is not True:
        return None
    grid = preview_grid(patch.metadata["geographic_bounds"], max_dimension)
    if grid is None:
        return None
    rgb, valid = resample_patch(patch, grid)
    if not valid.any():
        return None
    image = cv2.cvtColor(rgb, cv2.COLOR_RGB2BGRA)
    image[:, :, 3] = valid.astype(np.uint8) * 255
    okay, encoded = cv2.imencode(".png", image)
    return encoded.tobytes() if okay else None


class TemporaryPatches:
    """A bounded cache of display-authorized source pixels, held in memory only."""

    def __init__(self, limit=32_000_000):
        self.limit = limit
        self.size = 0
        self.patches = OrderedDict()

    def add(self, patch):
        size = patch.rgb.nbytes + patch.valid.nbytes
        if patch.metadata["permissions"].get("visualization") is not True or size > self.limit:
            return
        while self.size + size > self.limit:
            _, old = self.patches.popitem(last=False)
            self.size -= old.rgb.nbytes + old.valid.nbytes
        self.patches[patch.id] = patch
        self.size += size

    def get(self, window):
        return self.patches.get(window)

    def crop(self, window, column, row):
        patch = self.get(window)
        if patch is None:
            return None
        height, width = patch.valid.shape
        if not (0 <= column < width and 0 <= row < height):
            return None
        radius = 12
        x0, x1 = max(0, column-radius), min(width, column+radius+1)
        y0, y1 = max(0, row-radius), min(height, row+radius+1)
        tile = patch.rgb[y0:y1, x0:x1].copy()
        tile[~patch.valid[y0:y1, x0:x1]] = 0
        image = np.zeros((2*radius+1, 2*radius+1, 3), dtype=np.uint8)
        x, y = radius+x0-column, radius+y0-row
        image[y:y+len(tile), x:x+tile.shape[1]] = tile
        okay, encoded = cv2.imencode(".png", image[..., ::-1])
        return encoded.tobytes() if okay else None
