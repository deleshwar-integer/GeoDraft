"""Evaluate Stage 2 refinement and optional enhancement against reviewed stations."""
import argparse
from dataclasses import replace
import json
from pathlib import Path
from time import perf_counter

import cv2
import numpy as np
from pyproj import Transformer
from scipy.interpolate import PchipInterpolator

from engine.boc.web import read_run
from engine.imagery_reference.adaptive import MODES, RefinementSettings
from engine.imagery_reference.benchmark import authorized, metrics
from engine.imagery_reference.feature_analysis import VARIANTS, enhanced
from engine.imagery_reference.optimizer import stitched_outcomes
from engine.imagery_reference.raster import RasterSource, grid_cells
from engine.imagery_reference.strips import plan_windows, project_boundary, unwrap
from engine.imagery_reference.subpixel import NativeCandidateRefiner
from engine.imagery_reference.tracking import track


# Apply a bounded filter to candidate imagery only. Native localization uses the original patch.
BILATERAL = {"diameter": 5, "sigma_color": 25, "sigma_space": 3}


def enhanced_strip(strip):
    image = cv2.bilateralFilter(strip.image, BILATERAL["diameter"],
                                BILATERAL["sigma_color"], BILATERAL["sigma_space"])
    supported = cv2.erode(strip.valid.astype("uint8"), np.ones((5, 5), "uint8"),
                          borderType=cv2.BORDER_CONSTANT, borderValue=0).astype(bool)
    image[~supported] = strip.image[~supported]
    return replace(strip, image=image)


def run(data, source, samples, tolerance, *, compare_enhancement=False):
    if not np.isfinite(tolerance) or tolerance <= 0 or not samples:
        raise ValueError("Provide reviewed stations and a positive evaluation tolerance.")
    crs = data["crs"]
    geographic = Transformer.from_crs(crs, 4326, always_xy=True)
    plans, _ = plan_windows(data, crs)
    axes = {(plan.road, plan.part): plan.line for plan in plans}
    for row in samples:
        axis = axes.get((row["road_id"], row.get("axis_part", 0)))
        if axis is None or not 0 <= row["station_m"] <= axis.length or not np.isfinite(row["offset_m"]):
            raise ValueError("A reference station has an unknown road, invalid chainage, or nonfinite offset.")
    cells = grid_cells(project_boundary(data, crs), geographic)
    started = perf_counter()
    strips, failures = [], {}
    for plan in plans:
        try:
            strips.append(unwrap(plan, source, crs, geographic, cells, retain_native=True))
        except ValueError as exc:
            failures[plan.id] = str(exc)
    preparation = perf_counter()-started
    report = {"station_count": len(samples), "tolerance_m": tolerance, "unreadable_windows": failures, "modes": {}}
    variants = [(mode, mode, None) for mode in MODES]
    if compare_enhancement:
        variants.extend((name + "_quadratic", "quadratic", name)
                        for name in ("bilateral", "shadow_clahe", "shadow_clahe_gentle", "coarse_structure", "mild_sharpen"))
        report["enhancement_experiment"] = {
            "baseline": "quadratic",
            "variant": "bilateral_quadratic",
            "candidate_filter": BILATERAL.copy(),
            "additional_filters": {name: VARIANTS[name] for name in
                                   ("shadow_clahe", "shadow_clahe_gentle", "coarse_structure", "mild_sharpen")},
            "native_confirmation": "quadratic on original imagery",
            "opencv_version": cv2.__version__,
        }
    for name, mode, recipe in variants:
        started = perf_counter()
        settings = RefinementSettings(mode=mode, diagnostics=False)
        runs = []
        axis_index = {}
        for strip in strips:
            refiner = NativeCandidateRefiner(strip, settings) if mode != "none" else None
            candidate_strip = strip
            if recipe == "bilateral":
                candidate_strip = enhanced_strip(strip)
            elif recipe is not None:
                candidate_strip = enhanced(strip, recipe)
            rows = track(candidate_strip, refine_candidates=refiner)
            runs.append((strip, rows))
            key = strip.window.road, strip.window.part
            axis_index.setdefault(key, []).append((strip, rows))
        tracking = perf_counter()-started
        outcomes = stitched_outcomes(runs, geographic)
        profiles = {}
        widths = []
        for outcome in outcomes:
            for item in outcome["proposals"]:
                stations = item["stations"]
                distances = [row["station_m"] for row in stations]
                model = PchipInterpolator(distances, [row["lateral_displacement_m"] for row in stations],
                                          extrapolate=False)
                profiles.setdefault((item["road_id"], item["axis_part"]), []).append((distances, model))
                widths.append(item["maximum_width_error_m"])
        track_values, proposal_values = [], []
        false = 0
        for row in samples:
            axis = row["road_id"], row.get("axis_part", 0)
            distance = row["station_m"]
            estimate = None
            for strip, rows in axis_index.get(axis, []):
                if not strip.window.start <= distance <= strip.window.end:
                    continue
                nearest = min(rows, key=lambda item: abs(strip.stations[item["column"]]-distance))
                if nearest["pair"] and abs(strip.stations[nearest["column"]]-distance) < 1:
                    estimate = nearest["pair"].shift_m
                    break
            track_values.append(estimate)
            if estimate is not None and (row.get("occluded", False) or abs(estimate-row["offset_m"]) > tolerance):
                false += 1
            proposal_values.append(next((float(model(distance)) for stations, model in profiles.get(axis, [])
                                         if stations[0] < distance <= stations[-1]), None))
        total = sum(item is not None for item in track_values)

        def median_and_coverage(values):
            errors = [abs((value if value is not None else 0)-row["offset_m"])
                      for value, row in zip(values, samples)]
            return {"median_lateral_error_m": float(np.median(errors)),
                    "percent_stations_within_tolerance": float(100*np.mean(np.asarray(errors) <= tolerance))}

        report["modes"][name] = {
            "paired": metrics(samples, track_values, tolerance, preparation+tracking,
                              false_accepted_stations=false, false_acceptance_percent=100*false/total if total else None,
                              **median_and_coverage(track_values)),
            "fitted": metrics(samples, proposal_values, tolerance, preparation+perf_counter()-started,
                              maximum_width_error_m=max(widths, default=None),
                              **median_and_coverage(proposal_values)),
        }
        if compare_enhancement:
            errors = [abs(value - row["offset_m"]) for value, row in zip(track_values, samples)
                      if value is not None and not row.get("occluded", False)]
            visible = sum(not row.get("occluded", False) for row in samples)
            occluded = len(samples) - visible
            report["modes"][name]["visible_pair_quality"] = {
                "visible_reference_stations": visible,
                "visible_stations_with_pairs": len(errors),
                "visible_pair_coverage_percent": 100 * len(errors) / visible if visible else None,
                "median_observed_lateral_error_m": float(np.median(errors)) if errors else None,
                "p95_observed_lateral_error_m": float(np.percentile(errors, 95)) if errors else None,
                "out_of_tolerance_pairs": sum(error > tolerance for error in errors),
                "occluded_reference_stations": occluded,
                "pairs_at_occluded_stations": total - len(errors),
            }
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--imagery", type=Path, required=True)
    parser.add_argument("--references", type=Path, required=True)
    parser.add_argument("--tolerance-m", type=float, required=True)
    parser.add_argument("--allow-imagery-analysis", action="store_true", required=True)
    parser.add_argument("--compare-enhancement", action="store_true",
                        help="Compare bilateral, shadow CLAHE and coarse structure with the raw quadratic baseline.")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    reference = json.loads(args.references.read_bytes())
    report = run(read_run(args.run), RasterSource(args.imagery, authorized()), reference["stations"],
                 args.tolerance_m, compare_enhancement=args.compare_enhancement)
    report["reference_source"] = reference.get("source")
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, indent=2, allow_nan=False)


if __name__ == "__main__":
    main()
