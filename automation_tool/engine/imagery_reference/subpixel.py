"""Refine plausible curb candidates using the original orthophoto samples."""
from dataclasses import asdict, dataclass, replace

import cv2
import numpy as np
from scipy.ndimage import map_coordinates
from scipy.signal import find_peaks

from engine.imagery_reference.adaptive import RefinementSettings, estimate_native
from engine.imagery_reference.native import PixelMapping


@dataclass(frozen=True)
class Config:
    radius_px: float = 2.0
    step_px: float = .5
    min_contrast: float = 10.0
    min_orientation: float = .75
    ambiguity_ratio: float = .85
    max_profile_spread_px: float = .85

    def __post_init__(self):
        if not (0 < self.step_px <= 1 and 2*self.step_px <= self.radius_px <= 6):
            raise ValueError("Use a bounded search radius and a sampling step of at most one native pixel.")


@dataclass(frozen=True)
class Localization:
    original_col_row: tuple
    normal_col_row: tuple
    sample_offsets_px: tuple
    gradient: tuple = ()
    refined_col_row: tuple | None = None
    displacement_px: float | None = None
    contrast: float | None = None
    quality: float | None = None
    uncertainty_px: float | None = None
    reason: str | None = None


def quadratic_peak(a, b, c):
    curvature = a - 2*b + c
    if not (b >= max(a, c) and curvature < -max(1e-6, b*.015)):
        return None
    delta = .5*(a-c)/curvature
    return float(delta) if abs(delta) <= .5 else None


class Localizer:
    def __init__(self, patch, config=Config()):
        self.config = config
        self.valid = patch.valid
        rgb = np.ascontiguousarray(patch.rgb)
        lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
        self.lab = lab
        n = int(config.radius_px/config.step_px)
        self.steps = np.arange(-n, n+1)*config.step_px

    def sample(self, points):
        coords = np.moveaxis(points[..., ::-1], -1, 0)
        good = map_coordinates(self.valid, coords, order=1, output=np.float32, mode="constant", cval=0,
                               prefilter=False) >= .99999
        colors = np.stack([map_coordinates(self.lab[..., channel], coords, order=1,
                                           mode="constant", cval=0, prefilter=False)
                           for channel in range(3)], axis=-1)
        return colors, good

    def locate(self, origin, normal, tangent=None):
        normal = np.asarray(normal, dtype=float)
        length = np.linalg.norm(normal)
        if not np.isfinite(length) or length <= 0:
            raise ValueError("A finite nonzero native pixel normal is required.")
        normal = normal / length
        tangent = np.asarray(tangent if tangent is not None else [-normal[1], normal[0]], dtype=float)
        tangent = tangent / np.linalg.norm(tangent)
        config = self.config
        result = Localization(tuple(map(float, origin)), tuple(map(float, normal)),
                              tuple(map(float, self.steps)))
        points = (np.asarray(origin) + self.steps[None, :, None]*normal
                  + np.array([-1, 0, 1])[:, None, None]*tangent)
        flanks = np.stack([points-.7*normal, points+.7*normal, points-.7*tangent, points+.7*tangent])
        colors, good = self.sample(flanks)
        if not good.all():
            return replace(result, reason="Native search intersects NoData or the patch boundary.")
        across = np.linalg.norm(colors[1]-colors[0], axis=-1)
        along = np.linalg.norm(colors[3]-colors[2], axis=-1)
        orientation = across/np.maximum(np.hypot(across, along), 1e-6)
        profile = np.median(across, axis=0)
        result = replace(result, gradient=tuple(map(float, profile)))
        peaks = find_peaks(profile, height=config.min_contrast)[0]
        peaks = [int(i) for i in peaks if np.min(orientation[:, i]) >= config.min_orientation]
        if not peaks:
            return replace(result, reason="No resolved, aligned native color transition.")
        peaks.sort(key=lambda index: profile[index], reverse=True)
        index = peaks[0]
        if any(profile[i] >= config.ambiguity_ratio*profile[index] for i in peaks[1:]):
            return replace(result, reason="Competing native transitions.")
        if max(profile[0], profile[-1]) >= config.ambiguity_ratio*profile[index]:
            return replace(result, reason="Native transition reaches the search limit.")
        delta = quadratic_peak(*map(float, profile[index-1:index+2]))
        if delta is None:
            return replace(result, reason="Native peak cannot be stably interpolated.")
        best = np.argmax(across, axis=1)
        spread = float(max(abs(self.steps[best] - self.steps[index])))
        if spread > config.max_profile_spread_px or np.min(across[:, index]) < config.min_contrast:
            return replace(result, reason="The transition lacks consistent adjacent support.")
        displacement = float(self.steps[index] + delta*config.step_px)
        refined = np.asarray(origin) + displacement*normal
        contrast = float(profile[index])
        quality = float(contrast/(contrast+20)*np.min(orientation[:, index]))
        uncertainty = max(config.step_px/2, spread)
        return replace(result, refined_col_row=tuple(map(float, refined)), displacement_px=displacement,
                       contrast=contrast, quality=quality, uncertainty_px=uncertainty)


class PointRefiner:
    def __init__(self, patch, projected_crs, settings):
        self.settings = settings
        self.localizer = Localizer(patch, Config(radius_px=settings.max_displacement_px,
                                                 step_px=min(.5, settings.max_displacement_px/2),
                                                 min_contrast=settings.min_contrast))
        self.mapping = PixelMapping(patch, projected_crs)

    def refine(self, center, normal, scale, *, allow_curve=False):
        origin, tip = self.mapping.pixels([center, center + normal*scale])
        direction = tip-origin
        direction /= np.linalg.norm(direction)
        settings = self.settings
        if settings.mode == "quadratic":
            result = self.localizer.locate(origin, direction)
            pixel = result.refined_col_row
            record = asdict(result)
            record["selected_method"] = "quadratic" if pixel is not None else None
        else:
            selected, record = estimate_native(self.localizer.lab, self.localizer.valid, origin, direction,
                                               settings, self.mapping.ground, allow_curve=allow_curve)
            pixel = selected.pixel if selected else None
            record.update(original_col_row=origin.tolist(), normal_col_row=direction.tolist(),
                          refined_col_row=pixel, quality=selected.evidence_quality if selected else None,
                          uncertainty_px=None, gradient=(), sample_offsets_px=(-2, 2))
            if settings.diagnostics:
                profile = self.localizer.locate(origin, direction)
                record.update(gradient=profile.gradient, sample_offsets_px=profile.sample_offsets_px)
        if not settings.diagnostics:
            record.pop("estimates", None)
            record.pop("gradient", None)
        if pixel is None:
            return None, record
        ground = self.mapping.ground(pixel)
        record["projected_xy"] = ground.tolist()
        return ground, record


class NativeCandidateRefiner:
    """Update candidate offsets before the existing width checks and paired tracking."""

    def __init__(self, strip, settings=RefinementSettings(mode="quadratic")):
        self.strip = strip
        self.refiner = PointRefiner(strip.native, strip.metadata["engineering_crs"], settings)

    def __call__(self, column, sides):
        strip = self.strip
        updated, diagnostics = [[], []], []
        normal = strip.normals[column]
        for side, candidates in enumerate(sides):
            for edge in candidates:
                center = strip.ground(column, edge.offset_m)
                # The engineering normal remains signed positive to the left after conversion.
                ground, record = self.refiner.refine(center, normal, strip.gsd)
                record.update(side=("right", "left")[side], initial_offset_m=edge.offset_m,
                              interpretation=edge.interpretation)
                if ground is not None:
                    offset = float((ground - strip.centers[column]) @ normal)
                    record["refined_offset_m"] = offset
                    if abs(offset-strip.expected[column, side]) <= strip.window.search_m:
                        updated[side].append(replace(edge, offset_m=offset))
                    else:
                        record["reason"] = "Refined candidate falls outside the lateral search limit."
                diagnostics.append(record)
        return updated, diagnostics
