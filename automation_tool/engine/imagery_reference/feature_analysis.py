"""Bounded candidate experiments for the Native Subpixel review pipeline."""
from dataclasses import replace
from time import perf_counter

import cv2
import numpy as np
from rasterio.errors import RasterioError

from engine.imagery_reference.subpixel import NativeCandidateRefiner
from engine.imagery_reference.tracking import track


MAX_ATTEMPTS = 3
EXPANDED_SEARCH_M = 4.5
VARIANTS = {
    "bilateral": {"diameter": 5, "sigma_color": 25, "sigma_space": 3},
    "shadow_clahe": {"clip_limit": 1.4, "grid": 8},
    "shadow_clahe_gentle": {"clip_limit": 1.1, "grid": 8},
    "coarse_structure": {"scale": .5},
    "mild_sharpen": {"sigma": .85, "gain": .35, "maximum_delta": 12},
}


def feature_maps(strip, rows):
    """Learn local LAB profiles from the interior of original-native confirmed pairs."""
    lab = cv2.cvtColor(strip.image, cv2.COLOR_RGB2LAB).astype(np.float32)
    profiles = []
    for row in rows:
        if row["pair"] is None:
            continue
        column = row["column"]
        r, l = row["pair"].right.offset_m, row["pair"].left.offset_m
        inside = (strip.offsets >= r + .2*(l-r)) & (strip.offsets <= l - .2*(l-r))
        pixels = lab[inside & strip.valid[:, column], column]
        if len(pixels) >= 3:
            profiles.append((float(strip.stations[column]), np.median(pixels, axis=0)))
    surface = None
    local_profiles = []
    if len(profiles) >= 4:
        surface = np.full(strip.valid.shape, np.nan, dtype=np.float32)
        # Learn overlapping local profiles so lighting or material can vary along the road.
        for first in np.arange(strip.stations[0], strip.stations[-1] + .01, 12):
            colors = [color for station, color in profiles if abs(station - first - 6) <= 12]
            columns = np.flatnonzero((strip.stations >= first) & (strip.stations < first + 12))
            if len(colors) < 4 or not len(columns):
                continue
            center = np.median(colors, axis=0)
            spread = np.maximum(np.median(np.abs(colors-center), axis=0)*1.48, [12, 6, 6])
            distances = np.linalg.norm((lab[:, columns] - center) / spread, axis=2)
            surface[:, columns] = np.where(strip.valid[:, columns], np.exp(-.5*distances**2), np.nan)
            local_profiles.append({"station_m": float(first+6), "lab": center.tolist(),
                                   "support_stations": len(colors)})
    gray = cv2.cvtColor(strip.image, cv2.COLOR_RGB2GRAY)
    valid = cv2.erode(strip.valid.astype("uint8"), np.ones((7, 7), "uint8"),
                      borderType=cv2.BORDER_CONSTANT, borderValue=0).astype(bool)
    fine = cv2.Scharr(cv2.GaussianBlur(gray, (3, 3), .6), cv2.CV_32F, 0, 1)
    coarse = cv2.Scharr(cv2.GaussianBlur(gray, (7, 7), 1.5), cv2.CV_32F, 0, 1)
    longitudinal = cv2.Scharr(cv2.GaussianBlur(gray, (3, 3), .6), cv2.CV_32F, 1, 0)
    orientation = np.abs(fine) / np.maximum(np.hypot(fine, longitudinal), 1)
    boundary = np.where(valid, np.sqrt(np.abs(fine*coarse)) * orientation / 4080, np.nan)
    boundary = np.clip(boundary, 0, 1)
    luminance = gray.astype(np.float32)
    mean = cv2.blur(luminance, (5, 5))
    texture = np.sqrt(np.maximum(cv2.blur(luminance**2, (5, 5))-mean**2, 0))
    vegetation = getattr(strip, "ndvi", None)
    if vegetation is None:
        rgb = strip.image.astype(np.int16)
        vegetation = np.clip((2*rgb[:, :, 1]-rgb[:, :, 0]-rgb[:, :, 2])/64, 0, 1)
    return {"surface": surface, "boundary": boundary, "directional_coherence": np.where(valid, orientation, np.nan),
            "texture_stddev": np.where(valid, texture, np.nan),
            "vegetation_cue": np.where(strip.valid, vegetation, np.nan)}, local_profiles


def enhanced(strip, name):
    params = VARIANTS[name]
    if name == "bilateral":
        rgb = cv2.bilateralFilter(strip.image, params["diameter"], params["sigma_color"], params["sigma_space"])
    elif name.startswith("shadow_clahe"):
        lab = cv2.cvtColor(strip.image, cv2.COLOR_RGB2LAB)
        light = lab[:, :, 0]
        # Keep adjustment local to dim pixels and limit the change before converting back to RGB.
        adjusted = cv2.createCLAHE(clipLimit=params["clip_limit"], tileGridSize=(params["grid"],)*2).apply(light)
        weight = np.clip((120 - light.astype(float))/72, 0, 1)
        change = np.clip(adjusted.astype(float) - light, -12, 20) * weight
        lab[:, :, 0] = np.clip(light + change, 0, 255).astype(np.uint8)
        rgb = cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)
    elif name == "mild_sharpen":
        source = strip.image.astype(np.float32)
        smoothed = cv2.GaussianBlur(source, (5, 5), params["sigma"])
        delta = np.clip((source-smoothed)*params["gain"], -params["maximum_delta"], params["maximum_delta"])
        rgb = np.clip(source+delta, 0, 255).astype(np.uint8)
    else:
        height, width = strip.image.shape[:2]
        coarse = cv2.resize(strip.image, (max(1, width//2), max(1, height//2)), interpolation=cv2.INTER_AREA)
        rgb = cv2.resize(coarse, (width, height), interpolation=cv2.INTER_LINEAR)
    valid = cv2.erode(strip.valid.astype("uint8"), np.ones((7, 7), "uint8"),
                      borderType=cv2.BORDER_CONSTANT, borderValue=0).astype(bool)
    if name.startswith("shadow_clahe") and not strip.valid.all():
        # CLAHE tiles share histograms with surrounding pixels. Avoid nodata bias.
        return strip
    rgb[~valid] = strip.image[~valid]
    return replace(strip, image=rgb)


def supported_pairs(strip, rows):
    pairs = {}
    for row in rows:
        j = row["column"]
        if strip.window.start <= strip.stations[j] <= strip.window.end and row["pair"] is not None:
            pairs[j] = row["pair"].shift_m
    return pairs


def assess(baseline, trial):
    shared = baseline.keys() & trial.keys()
    contradictory = sum(abs(baseline[j]-trial[j]) > .25 for j in shared)
    lost = len(baseline.keys() - trial.keys())
    gain = len(trial.keys() - baseline.keys())
    if contradictory or lost > max(1, len(baseline)//10):
        return False, "native_pair_regression"
    if gain - lost < 3:
        return False, "insufficient_native_gain"
    return True, "native_gain"


def analyze_candidates(strip, rows, settings, quality, reread, previous=None):
    """Select a supplemental stream for review. The raw stream remains the CAD baseline."""
    if quality.get("valid_core_pixel_fraction", 1) < .60:
        return strip, rows, {"attempts": [], "selected": "raw", "stop": "insufficient_valid_imagery"}, None
    baseline = supported_pairs(strip, rows)
    baseline_edges = {row["column"]: row["pair"] for row in rows if row["pair"] is not None}
    eligible = sum(np.isfinite(strip.expected[row["column"]]).all()
                   and strip.window.start <= strip.stations[row["column"]] <= strip.window.end for row in rows)
    recipe_names = []
    if quality.get("dark_pixel_fraction", 0) >= .12 or quality.get("luminance_contrast_p95_p05", 255) < 40:
        recipe_names += ["shadow_clahe", "shadow_clahe_gentle"]
    if quality.get("median_filter_residual_mad", 0) >= 3:
        recipe_names.append("bilateral")
    masked_curve = sum(row.get("reason") == "Outside the valid straight-approach mask." for row in rows)
    curvature_trial = masked_curve >= max(14, len(rows)//4)
    if not curvature_trial and (not eligible or len(baseline)/eligible >= .80):
        return strip, rows, {"attempts": [], "selected": "raw", "stop": "sufficient_raw_support"}, None
    if quality.get("laplacian_variance", 1000) < 35 and quality.get("luminance_contrast_p95_p05", 0) >= 30:
        recipe_names.append("mild_sharpen")
    recipe_names += ["coarse_structure", "expanded_roi"]
    if curvature_trial:
        recipe_names.insert(0, "curved_approach")
    signature = (strip.metadata["source"], strip.metadata.get("acquisition_date"), tuple(recipe_names),
                 round(strip.gsd, 1))
    if previous and previous[0] == signature and previous[1] in recipe_names:
        recipe_names.remove(previous[1])
        recipe_names.insert(0, previous[1])
    # Reserve the last attempt for wider imagery when the raw window lacks coverage.
    if "expanded_roi" in recipe_names[MAX_ATTEMPTS:]:
        recipe_names = recipe_names[:MAX_ATTEMPTS-1] + ["expanded_roi"]
    refiner = None
    attempts = []
    for name in recipe_names[:MAX_ATTEMPTS]:
        started = perf_counter()
        if name == "expanded_roi":
            recipe = {"search_m": EXPANDED_SEARCH_M}
        elif name == "curved_approach":
            recipe = {"minimum_tangent_chord_m": 1.25}
        else:
            recipe = VARIANTS[name]
        attempt = {"strategy": name, "parameters": recipe}
        attempts.append(attempt)
        try:
            if name in {"expanded_roi", "curved_approach"}:
                plan = (replace(strip.window, search_m=EXPANDED_SEARCH_M) if name == "expanded_roi"
                        else replace(strip.window, allow_curved_approach=True))
                trial_strip = reread(plan)
                if (not np.array_equal(trial_strip.stations, strip.stations)
                        or trial_strip.metadata["source"] != strip.metadata["source"]
                        or trial_strip.metadata.get("acquisition_date") != strip.metadata.get("acquisition_date")):
                    attempt["result"] = "incompatible_reference_grid"
                    continue
                # Expanded windows keep the station grid but use a new native affine.
                trial = track(trial_strip, refine_candidates=NativeCandidateRefiner(trial_strip, settings))
            else:
                trial_strip = strip
                altered = enhanced(strip, name)
                if altered is strip:
                    attempt["result"] = "nodata_in_enhancement_window"
                    continue
                if refiner is None:
                    refiner = NativeCandidateRefiner(strip, settings)
                trial = track(altered, refine_candidates=refiner)
            observed = supported_pairs(trial_strip, trial)
            accepted, reason = assess(baseline, observed)
            edge_conflicts = sum(
                max(abs(row["pair"].right.offset_m-baseline_edges[row["column"]].right.offset_m),
                    abs(row["pair"].left.offset_m-baseline_edges[row["column"]].left.offset_m))
                > max(.24, 1.15 * strip.gsd)
                for row in trial if row["pair"] is not None and row["column"] in baseline_edges
            )
            if edge_conflicts:
                accepted, reason = False, "native_individual_edge_disagreement"
            attempt.update(result=reason, paired_stations=len(observed), individual_edge_conflicts=edge_conflicts)
            if accepted:
                return trial_strip, trial, {"attempts": attempts, "selected": name, "stop": "sufficient_gain"}, (signature, name)
        except (ValueError, OSError, RasterioError, cv2.error) as error:
            attempt.update(result="unavailable", detail=str(error))
        finally:
            attempt["elapsed_s"] = round(perf_counter()-started, 3)
    stop = "attempt_budget" if len(recipe_names) >= MAX_ATTEMPTS else "no_further_gain"
    return strip, rows, {"attempts": attempts, "selected": "raw", "stop": stop}, previous
