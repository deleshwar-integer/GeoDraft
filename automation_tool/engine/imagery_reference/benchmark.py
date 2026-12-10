"""Compare five BOC methods against independently supplied station offsets."""
import argparse
from bisect import bisect_left
import json
from pathlib import Path
from time import perf_counter

import numpy as np
from pyproj import Transformer
from scipy.interpolate import PchipInterpolator

from engine.boc.web import read_run
from engine.boc.auto_shift import detect_road_shifts
from engine.imagery_reference.optimizer import stitched_outcomes
from engine.imagery_reference.raster import RasterSource, grid_cells
from engine.imagery_reference.strips import frames, plan_windows, project_boundary, unwrap
from engine.imagery_reference.tracking import track


def metrics(samples, predicted, tolerance, elapsed, **details):
    truth = np.asarray([row["offset_m"] for row in samples])
    known = np.asarray([value is not None for value in predicted], dtype=bool)
    offsets = np.asarray([value if value is not None else 0 for value in predicted])
    baseline = np.abs(truth)
    error = np.abs(offsets-truth)
    changed = np.abs(offsets) >= .10
    eligible = baseline > tolerance
    return {"mean_lateral_error_m": float(np.mean(error)),
            "p95_lateral_error_m": float(np.percentile(error, 95)),
            "mean_original_error_m": float(np.mean(baseline)),
            "percent_reference_stations_with_evidence": float(100*np.mean(known)),
            "percent_reference_stations_corrected": float(100*np.mean(changed & (error <= tolerance))),
            "percent_eligible_corrected_within_tolerance": (
                float(100*np.count_nonzero(eligible & changed & (error <= tolerance))/np.count_nonzero(eligible))
                if eligible.any() else None),
            "incorrect_correction_percent_of_changed_stations": (
                float(100*np.count_nonzero(changed & (error > baseline + tolerance))/np.count_nonzero(changed))
                if changed.any() else None),
            "processing_time_s": round(elapsed, 3), **details}


def run_benchmark(data, high, coarse, samples, tolerance):
    if not samples or not np.isfinite(tolerance) or tolerance <= 0:
        raise ValueError("Use a positive evaluation tolerance and independently reviewed stations.")
    metric = data["crs"]
    geo = Transformer.from_crs(metric, 4326, always_xy=True)
    area = project_boundary(data, metric)
    cells = grid_cells(area, geo)
    plans, _ = plan_windows(data, metric)
    road_axes = {(plan.road, plan.part): plan.line for plan in plans}
    if any((row["road_id"], row.get("axis_part", 0)) not in road_axes for row in samples):
        raise ValueError("A benchmark station names a road or part outside the saved BOC.")
    for row in samples:
        line = road_axes[row["road_id"], row.get("axis_part", 0)]
        if not (0 <= row["station_m"] <= line.length and np.isfinite(row["offset_m"])):
            raise ValueError("Benchmark stations need finite signed offsets and a valid station distance.")

    report = {"tolerance_m": tolerance, "station_count": len(samples), "methods": {}}
    for label, resolution in (("A_existing_naip_resolution", coarse),
                              ("B_existing_local_edges_high_resolution", high)):
        started = perf_counter()
        legacy = detect_road_shifts(data, resolution)
        values = []
        for row in samples:
            line = road_axes[row["road_id"], row.get("axis_part", 0)]
            _, n, _ = frames(line, [row["station_m"]])
            outcome = legacy["roads"][row["road_id"]]
            values.append(float(n[0] @ outcome["shift_xy_m"]) if outcome["status"] == "shifted"
                          else 0 if outcome["status"] == "retained" else None)
        info = RasterSource(resolution, authorized()).describe(metric)
        report["methods"][label] = metrics(samples, values, tolerance, perf_counter()-started,
                                            native_gsd_m=info["native_gsd_m"],
                                            road_outcomes=legacy["summary"])

    prepare = perf_counter()
    source = RasterSource(high, authorized())
    strips, failures = {}, {}
    for plan in plans:
        try:
            strips[plan.id] = unwrap(plan, source, metric, geo, cells)
        except ValueError as error:
            failures[plan.id] = str(error)
    unwrap_time = perf_counter()-prepare
    paired = {}
    paired_time = 0
    for label, strategy in (("C_unwrapped_independent_edges", "local"),
                             ("D_unwrapped_paired_tracking", "paired")):
        started = perf_counter()
        tracked = {key: track(strip, method=strategy) for key, strip in strips.items()}
        values = []
        for row in samples:
            candidates = [(strip, tracked[key]) for key, strip in strips.items()
                          if strip.window.road == row["road_id"] and strip.window.part == row.get("axis_part", 0)
                          and strip.window.start <= row["station_m"] <= strip.window.end]
            estimate = None
            for strip, track_rows in candidates:
                nearest = min(track_rows, key=lambda item: abs(strip.stations[item["column"]]-row["station_m"]))
                if nearest["pair"] and abs(strip.stations[nearest["column"]]-row["station_m"]) < 1:
                    estimate = nearest["pair"].shift_m
                    break
            values.append(estimate)
        elapsed = perf_counter()-started
        report["methods"][label] = metrics(samples, values, tolerance, elapsed+unwrap_time,
                                            unreadable_windows=len(failures))
        if strategy == "paired":
            paired, paired_time = tracked, elapsed

    started = perf_counter()
    outcomes = stitched_outcomes(((strips[key], rows) for key, rows in paired.items()), geo)
    sections = [part for window in outcomes for part in window["proposals"]]
    profiles = []
    for item in sections:
        stations = item["stations"]
        distances = [row["station_m"] for row in stations]
        samples_for_profile = [row["lateral_displacement_m"] for row in stations]
        profiles.append((item, distances, PchipInterpolator(distances, samples_for_profile, extrapolate=False)))
    estimates = []
    for row in samples:
        estimate = None
        for item, distances, profile in profiles:
            if item["road_id"] != row["road_id"] or item["axis_part"] != row.get("axis_part", 0):
                continue
            index = bisect_left(distances, row["station_m"])
            if 0 < index < len(distances):
                estimate = float(profile(row["station_m"]))
                break
        estimates.append(estimate)
    report["methods"]["E_paired_fixed_width_alignment"] = metrics(
        samples, estimates, tolerance, unwrap_time+paired_time+(perf_counter()-started),
        observed_length_m=sum(window["observed_length_m"] for window in outcomes),
        eligible_length_m=sum(plan.end-plan.start for plan in plans),
        proposed_length_m=sum(part["length_m"] for part in sections),
        max_modeled_width_error_m=max((part["maximum_width_error_m"] for part in sections), default=None),
        proposed_sections=len(sections), unreadable_windows=len(failures))
    return report


def authorized():
    return {"kind": "user_geotiff", "permissions": {"acquisition": True, "processing": True,
                                                    "derivatives": True, "visualization": False,
                                                    "persistent_cache": False}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--high", type=Path, required=True)
    parser.add_argument("--coarse", type=Path, required=True)
    parser.add_argument("--references", type=Path, required=True)
    parser.add_argument("--tolerance-m", type=float, required=True)
    parser.add_argument("--allow-imagery-analysis", action="store_true", required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    document = json.loads(args.references.read_bytes())
    report = run_benchmark(read_run(args.run), args.high, args.coarse, document["stations"], args.tolerance_m)
    report["reference_source"] = document.get("source", "Engineer-supplied references")
    report["review_measurements"] = document.get("review_measurements", {})
    with args.output.open("x", encoding="utf-8") as stream:
        json.dump(report, stream, allow_nan=False, indent=2)


if __name__ == "__main__":
    main()
