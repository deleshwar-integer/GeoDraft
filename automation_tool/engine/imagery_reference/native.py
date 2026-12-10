"""Native pixel-center mapping and the contract for isolated boundary detectors."""
from dataclasses import dataclass, field
from typing import Protocol

import numpy as np
from affine import Affine
from pyproj import CRS, Transformer

from engine.road_detail.imagery import affine_xy


@dataclass(frozen=True)
class NativePatch:
    id: str
    rgb: np.ndarray
    valid: np.ndarray
    affine: Affine
    crs: CRS
    gsd_m: float
    metadata: dict
    preprocessing: dict = field(default_factory=dict)


class PixelMapping:
    """Coordinates use zero-based (column, row) pixel centers in the cropped patch."""

    def __init__(self, patch, projected_crs):
        crs = CRS.from_user_input(projected_crs)
        if not crs.is_projected or any(axis.unit_conversion_factor != 1 for axis in crs.axis_info[:2]):
            raise ValueError("Native boundary measurements require a projected metre engineering CRS.")
        self.affine = patch.affine
        self.to_raster = Transformer.from_crs(crs, patch.crs, always_xy=True)
        self.to_grid = Transformer.from_crs(patch.crs, crs, always_xy=True)

    def pixels(self, ground):
        x, y = self.to_raster.transform(*np.asarray(ground).T)
        return np.asarray(affine_xy(~self.affine, x, y)).T - .5

    def ground(self, pixels):
        x, y = affine_xy(self.affine, *(np.asarray(pixels) + .5).T)
        return np.asarray(self.to_grid.transform(x, y)).T


@dataclass(frozen=True)
class BoundaryPolyline:
    vertices: tuple[tuple[float, float], ...]
    orientation: str | None = None
    confidence: float | None = None


@dataclass(frozen=True)
class BoundaryPrediction:
    patch_id: str
    model_id: str
    model_version: str
    inference_seconds: float
    polylines: tuple[BoundaryPolyline, ...]
    preprocessing: dict
    pixel_convention: str = "zero_based_native_col_row_centers"


class BoundaryDetector(Protocol):
    def predict(self, patch: NativePatch) -> BoundaryPrediction:
        """Run inference and invert spatial preprocessing before returning vertices."""
        ...
