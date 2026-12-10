"""Run Stage 2 as a single comparison job against the completed base draft."""
from collections import Counter, OrderedDict, defaultdict
from dataclasses import asdict
from concurrent.futures import ThreadPoolExecutor
from functools import partial
import json
import logging
from shutil import copyfile
from threading import Lock, Thread
from time import perf_counter
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

import cv2
import numpy as np
from pyproj import Transformer
from rasterio.errors import RasterioError

from engine.boc.web import read_run
from engine.curve_refinement.review import export_approved, run_fingerprint
from engine.curve_refinement.service import refine
from engine.imagery_reference.adaptive import RefinementSettings
from engine.imagery_reference.boundary_context import context_allows_review, context_flags
from engine.imagery_reference.experiment import MODEL_BLOCKER, TemporaryPatches, collect, footprint_preview
from engine.imagery_reference.feature_analysis import VARIANTS, analyze_candidates, enhanced, feature_maps
from engine.imagery_reference.field_validation import handle_field
from engine.imagery_reference.google_compare import GoogleCaptureError, compare_window
from engine.imagery_reference.junctions import refine_points
from engine.imagery_reference.network_analysis import (common_offset, disconnected_junctions,
                                                        native_seams)
from engine.imagery_reference.optimizer import (BRIDGE_GAP_M, BRIDGE_SHIFT_TOLERANCE_M, corrections, feature,
                                                 stitched_outcomes)
from engine.imagery_reference.profile_validation import shared_profile_checks
from engine.imagery_reference.raster import RasterSource, RasterStack, configured_sources, grid_cells, reference_acquirer
from engine.imagery_reference.review_trials import LIMITS, ROAD_GAP_LIMIT_M, long_gap_trials, review_proposals
from engine.imagery_reference.strips import plan_windows, project_boundary, unwrap
from engine.imagery_reference.subpixel import NativeCandidateRefiner
from engine.imagery_reference.tracking import MAX_WIDTH_MISMATCH_M, WIDTH_MATCH, track
from engine.imagery_reference.trial_approval import handle_review
from engine.imagery_reference.web import bundle, saved_document

MAX_ROAD_PIXELS = 30_000_000
GOOGLE_VIEW_LIMIT = 24_000_000


def write_document(path, document):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(document, ensure_ascii=False, allow_nan=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def raster_thumbnail(strip):
    if strip.metadata["permissions"].get("visualization") is not True:
        return None
    image = strip.image.copy()
    image[~strip.valid] = 0
    height, width = image.shape[:2]
    scale = min(1, 850/width, 230/height)
    rgb = cv2.resize(image, (max(1, round(width*scale)), max(1, round(height*scale))),
                     interpolation=cv2.INTER_AREA)
    okay, encoded = cv2.imencode(".jpg", rgb[..., ::-1], [cv2.IMWRITE_JPEG_QUALITY, 82])
    return encoded.tobytes() if okay else None


def native_manifest(strip):
    entry = strip.metadata
    return {key: entry[key] for key in ("id", "source", "native_gsd_m", "geographic_bounds",
                                        "projected_bounds", "raster_crs", "affine", "grid_ids",
                                        "valid_pixel_fraction", "quality", "permissions")
            } | {"acquisition_date": entry.get("acquisition_date")}


def image_quality(strip):
    """Describe usable road-strip pixels before choosing an enhancement strategy."""
    image = strip.image
    gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
    valid = cv2.erode(strip.valid.astype("uint8"), np.ones((3, 3), "uint8"),
                      borderType=cv2.BORDER_CONSTANT, borderValue=0).astype(bool)
    core = (strip.stations >= strip.window.start) & (strip.stations <= strip.window.end)
    valid &= core[None, :]
    result = {
        "source": strip.metadata["source"],
        "acquisition_date": strip.metadata.get("acquisition_date"),
        "geographic_bounds": strip.metadata["geographic_bounds"],
        "native_gsd_m": strip.metadata["native_gsd_m"],
        "valid_core_pixel_fraction": float(strip.valid[:, core].mean()) if core.any() else 0.0,
        "independent_control_rmse_m": strip.metadata.get("control_rmse_m"),
        "independent_control_median_xy_m": strip.metadata.get("control_median_xy_m"),
        "registration_check": ("independent_controls_within_source_tolerance"
                               if strip.metadata.get("control_rmse_m") is not None
                               else "independent_controls_unavailable"),
        "band_handling": "RGB + identified NIR" if strip.ndvi is not None else "RGB",
        "nir_band": strip.metadata.get("nir_band"),
    }
    if strip.ndvi is not None:
        known = valid & np.isfinite(strip.ndvi)
        result["ndvi_support_fraction"] = float(known.sum()/max(valid.sum(), 1))
        result["ndvi_vegetation_fraction"] = float(np.mean(strip.ndvi[known] > .25)) if known.any() else None
    if not valid.any():
        return result
    luminance = gray[valid]
    p05, p50, p95 = np.percentile(luminance, (5, 50, 95))
    laplacian = cv2.Laplacian(gray, cv2.CV_32F)[valid]
    residual = gray.astype(np.float32) - cv2.medianBlur(gray, 3)
    rgb = image[valid].astype(np.int16)
    green_excess = 2 * rgb[:, 1] - rgb[:, 0] - rgb[:, 2]
    result.update(
        luminance_percentiles=[float(p05), float(p50), float(p95)],
        luminance_contrast_p95_p05=float(p95 - p05),
        clipped_pixel_fraction=float(np.mean((luminance == 0) | (luminance == 255))),
        dark_pixel_fraction=float(np.mean(luminance < 48)),
        laplacian_variance=float(laplacian.var()),
        median_filter_residual_mad=float(np.median(np.abs(residual[valid]))),
        rgb_green_excess_fraction=float(np.mean(green_excess > 24)),
    )
    return result


def window_diagnostics(strip, rows):
    counts = Counter()
    shifts = []
    window = strip.window
    width_tolerance = max(.24, 1.15 * strip.gsd)
    width_limit = next((row["width_limit_m"] for row in rows if "width_limit_m" in row), width_tolerance)
    for row in rows:
        column = row["column"]
        if not window.start <= strip.stations[column] <= window.end:
            continue
        right, left = row["sides"]
        if row["pair"] is not None:
            condition = "paired" if row["pair"].kind == WIDTH_MATCH else "paired_width_mismatch"
            shifts.append(abs(row["pair"].shift_m))
        elif row["pairs"]:
            condition = "pair_not_selected_by_tracking"
        elif row["reason"] == "Outside the valid straight-approach mask.":
            condition = "outside_modeled_approach"
        elif not right and not left:
            condition = "no_candidates_either_side"
        elif not right:
            condition = "no_right_candidate"
        elif not left:
            condition = "no_left_candidate"
        else:
            modeled_right, modeled_left = strip.expected[column]
            width = modeled_left - modeled_right
            within_limit = any(
                l.offset_m > r.offset_m
                and abs(l.offset_m - r.offset_m - width) <= width_limit
                for r in right for l in left
            )
            condition = "no_eligible_pair" if within_limit else "modeled_width_conflict"
        counts[condition] += 1
    eligible = sum(counts.values()) - counts.get("outside_modeled_approach", 0)
    support = len(shifts)/eligible if eligible else 0
    p90 = float(np.percentile(shifts, 90)) if shifts else None
    offset_limit = max(.15, .50*strip.gsd)
    alignment = "insufficient_support"
    if len(shifts) >= 7 and support >= .70:
        alignment = "retain_aligned" if p90 <= offset_limit else "displacement_detected"
    return {
        "alignment_check": {"status": alignment, "support_fraction": support, "p90_offset_m": p90,
                            "retention_tolerance_m": offset_limit},
        "status": "tracked",
        "image_quality": image_quality(strip),
        "core_station_range_m": [window.start, window.end],
        "sampled_station_range_m": strip.metadata["station_range_m"],
        "width_tolerance_m": width_tolerance,
        "width_mismatch_limit_m": width_limit,
        "observed_width_gap_m": next((row["width_prior_m"] for row in rows if "width_prior_m" in row), 0.0),
        "core_station_counts": dict(counts),
    }


def preview_maps(maps):
    """Sample likelihood layers on a small grid in road-strip coordinates."""
    output = {}
    for name, values in maps.items():
        if values is None:
            output[name] = None
            continue
        ii = np.linspace(0, values.shape[0]-1, min(20, values.shape[0])).round().astype(int)
        jj = np.linspace(0, values.shape[1]-1, min(64, values.shape[1])).round().astype(int)
        output[name] = [[float(round(value, 3)) if np.isfinite(value) else None for value in row]
                        for row in values[np.ix_(ii, jj)]]
    return output


def recovered_sections(strip, raw_rows, review_rows, strategy, geo):
    raw_columns = {row["column"] for row in raw_rows if row["pair"] is not None}
    supplemental = [row for row in review_rows if row["column"] not in raw_columns and row["pair"] is not None]
    trials = corrections(strip, supplemental, geo)["proposals"]
    kept = []
    for trial in trials:
        if trial["maximum_displacement_m"] > LIMITS.max_shift_m:
            continue
        trial["segment_id"] += "-recovered"
        trial.update(strategy=strategy, recommended_action="review_trial", qc_state="review_required")
        for station in trial["stations"]:
            station["evidence_type"] = "original_native_recovered_pair"
        kept.append(trial)
    return kept


def scan(data, stack, metric, geo, boundary, progress, *, native_result=None, settings=RefinementSettings(),
         network=None, window_view=None, native_preview=None, max_road_gap_m=ROAD_GAP_LIMIT_M,
         max_width_mismatch_m=MAX_WIDTH_MISMATCH_M):
    progress("identifying", "Identifying eligible roads and planning imagery windows.")
    plans, excluded = plan_windows(data, metric)
    cells = grid_cells(boundary, geo)
    grouped = defaultdict(list)
    for item in plans:
        grouped[item.road].append(item)
    examined = 0
    window_rows = []
    source_windows = []
    diagnostics = {}
    trials = defaultdict(list)
    registration = []
    gap_assessments = []
    seam_checks = []
    context_at = {}

    def reread(plan):
        return unwrap(plan, stack, metric, geo, cells, retain_native=True)


    def read(plan):
        try:
            strip = unwrap(plan, stack, metric, geo, cells,
                           retain_native=native_result is not None or native_preview is not None)
            return strip, None
        except ValueError as error:
            return None, str(error)
        except (OSError, RasterioError):
            return None, "The native imagery window could not be read."

    progress("imagery", "Reading imagery for the identified roads.", done=0, total=len(plans),
             roads_total=len(grouped), roads_excluded=len(excluded))
    with ThreadPoolExecutor(max_workers=4) as pool:
        for road_index, (road, parts) in enumerate(grouped.items(), 1):
            tracked = []
            previous_recipe = None
            pixels = 0
            for start in range(0, len(parts), 4):
                group = parts[start:start+4]
                progress("imagery", f"Reading source imagery for {road}.", done=examined, road=road,
                         road_index=road_index, window_id=group[0].id)
                for plan, (strip, reason) in zip(group, pool.map(read, group)):
                    if strip and pixels + strip.valid.size <= MAX_ROAD_PIXELS:
                        try:
                            if native_preview is not None:
                                native_preview(strip.native)
                                if native_result is None:
                                    strip.native = None
                            item = native_manifest(strip)
                            thumbnail = raster_thumbnail(strip)
                            progress("detection", f"Locating curb edges on {road}.", done=examined,
                                     window_id=plan.id, imagery=item, thumbnail=thumbnail)
                            pixels += strip.valid.size
                            if native_result is None:
                                rows = track(strip, max_width_mismatch_m=max_width_mismatch_m)
                                diagnostic = window_diagnostics(strip, rows)
                            else:
                                rows = track(strip, refine_candidates=NativeCandidateRefiner(strip, settings),
                                             max_width_mismatch_m=max_width_mismatch_m)
                                diagnostic = window_diagnostics(strip, rows)
                                if network is not None:
                                    maps, profiles = feature_maps(strip, rows)
                                    contexts, context_counts = context_flags(strip, rows, maps)
                                    diagnostic["boundary_context_counts"] = context_counts
                                    diagnostic["boundary_context"] = [
                                        {"station_m": float(strip.stations[column]), **record}
                                        for column, record in contexts.items() if record["flags"]
                                    ]
                                    for column, record in contexts.items():
                                        context_at[plan.id, float(strip.stations[column])] = record
                                    diagnostic["surface_profiles"] = profiles
                                    if item["permissions"].get("visualization") is True:
                                        diagnostic["likelihood_maps"] = preview_maps(maps)
                                        diagnostic["likelihood_map_bounds_m"] = {
                                            "stations": strip.metadata["station_range_m"],
                                            "offsets": strip.metadata["offset_range_m"],
                                        }
                                    progress("strategy", f"Checking enhancement and candidate strategies on {road}.",
                                             done=examined, window_id=plan.id)
                                    try:
                                        review_strip, review_rows, attempts, previous_recipe = analyze_candidates(
                                            strip, rows, settings, diagnostic["image_quality"], reread, previous_recipe)
                                        diagnostic["candidate_analysis"] = attempts
                                        if review_rows is not rows:
                                            review_maps, _ = feature_maps(review_strip, review_rows)
                                            recovered_context, _ = context_flags(review_strip, review_rows, review_maps)
                                            clean = [row for row in review_rows
                                                     if context_allows_review(recovered_context.get(row["column"], {}))]
                                            trials[plan.id].extend(recovered_sections(
                                                review_strip, rows, clean, attempts["selected"], geo))
                                            if review_strip is not strip:
                                                diagnostic["expanded_imagery"] = native_manifest(review_strip)
                                    except (ValueError, cv2.error) as error:
                                        diagnostic["candidate_analysis"] = {
                                            "selected": "raw", "stop": "supplemental_analysis_unavailable",
                                            "detail": str(error),
                                        }
                                    for row in rows:
                                        j = row["column"]
                                        pair = row["pair"]
                                        if pair is not None and plan.start <= strip.stations[j] < plan.end:
                                            source_key = (item["source"], item.get("acquisition_date") or "")
                                            registration.append((road, source_key, strip.normals[j], pair.shift_m,
                                                                 strip.metadata.get("control_rmse_m")))
                                native_result(strip, rows)
                            if window_view is not None:
                                window_view(strip, diagnostic)
                            diagnostics[plan.id] = diagnostic
                            tracked.append((strip, rows))
                            source_windows.append(item)
                            examined += 1
                            progress("detection", f"Finished checking window {plan.id} on {road}.", done=examined)
                            continue
                        except ValueError as error:
                            reason = str(error)
                    reason = reason or "Road window exceeds temporary raster capacity."
                    diagnostics[plan.id] = {
                        "status": "window_unavailable",
                        "core_station_range_m": [plan.start, plan.end],
                        "reason": reason,
                    }
                    window_rows.append({"window_id": plan.id, "road_id": road,
                                        "eligible_length_m": float(plan.end-plan.start),
                                        "observed_length_m": 0.0, "status": "uncertain",
                                        "reason": reason,
                                        "proposals": []})
                    examined += 1
                    progress("imagery", f"Window {plan.id} has no usable imagery or evidence.", done=examined,
                             window_id=plan.id)
            if tracked:
                progress("validation", f"Fitting and validating the correction profiles for {road}.", done=examined)
                outcomes = stitched_outcomes(tracked, geo)
                if native_result is not None:
                    direct_sections = defaultdict(list)
                    for row in outcomes:
                        for proposal in row["proposals"]:
                            stations = proposal["stations"]
                            direct_sections[proposal["axis_part"]].append(
                                (stations[0]["station_m"], stations[-1]["station_m"]))
                    for strip, rows in tracked:
                        trials[strip.window.id].extend(review_proposals(strip, rows, geo))
                    if network is not None:
                        checks = native_seams(tracked)
                        seam_checks.extend(checks)
                        incompatible = [set(check["windows"]) for check in checks if not check["compatible"]]
                        inferred, assessments = long_gap_trials(tracked, geo, max_gap=max_road_gap_m)
                        blocked = set()
                        for proposal in inferred:
                            if any(pair <= set(proposal["window_ids"]) for pair in incompatible):
                                blocked.add(proposal["segment_id"])
                            else:
                                trials[proposal["window_ids"][0]].append(proposal)
                        for assessment in assessments:
                            if blocked.intersection(assessment.get("trial_ids", [])):
                                assessment.update(status="retain_baseline", reason="native_registration_seam")
                        gap_assessments.extend(assessments)
                    for strip, _ in tracked:
                        direct = direct_sections[strip.window.part]
                        trials[strip.window.id] = [
                            proposal for proposal in trials[strip.window.id]
                            if not any(start <= station["station_m"] <= end
                                       for station in proposal["stations"] if station["evidence_type"] != "direct"
                                       for start, end in direct)
                            and all(context_allows_review(context_at.get(
                                (station["image_window_id"], station["station_m"]), {}))
                                    for station in proposal["stations"])
                        ]
                window_rows.extend(outcomes)
            del tracked
    for row in window_rows:
        row["diagnostics"] = diagnostics[row["window_id"]]
        if row["window_id"] in trials:
            row["review_trials"] = trials[row["window_id"]]
    if network is not None:
        geometry = [trial for proposals in trials.values() for trial in proposals]
        checks = shared_profile_checks(data, geometry)
        for trial in geometry:
            findings = checks[trial["segment_id"]]
            trial["validation_findings"] = findings
            trial["network_conflicts"] = [*findings["network"], *(
                {"reason": reason} for reason in findings["geometry"])]
            if trial["network_conflicts"]:
                trial["qc_state"] = "network_conflict"
        network.update(registration=common_offset(registration), road_gap_assessments=gap_assessments,
                       native_seams=seam_checks, junction_trials=disconnected_junctions(data, metric, geo, boundary))
    return window_rows, source_windows, excluded


def select_comparable_sections(proposals):
    """Require geometry validation and independent two-curb evidence at each fitted section."""
    sections = []
    for proposal in proposals:
        if proposal["validation_status"] != "geometry_checked" or len(proposal["stations"]) < 7:
            continue
        tolerance = max(.18, .85*proposal["native_gsd_m"])
        if proposal["median_residual_m"] <= tolerance and proposal["maximum_width_error_m"] <= .001:
            sections.append(proposal)
    return sections


def preview_features(folder, curve_report=None):
    display = []
    fitted = {}
    if curve_report:
        fitted = {row["curve_id"]: row["suggested_geometry"] for row in curve_report["curves"]
                  if row["status"] == "suggested"}
    for file, kind in (("plat_boc_edges", "boc"), ("plat_boc_centerlines", "midpoint"),
                       ("plat_corner_arcs", "curve")):
        for row in saved_document(folder, file)["features"]:
            props = row.get("properties", {})
            arc = f"BOC_{props.get('arc_id')}"
            geometry = fitted.get(arc) if kind == "curve" else None
            if row.get("geometry"):
                display.append(feature("refined_curve" if geometry else kind, geometry or row["geometry"],
                                       arc if kind == "curve" else props.get("road", kind)))
    return bundle(display)


def comparison_overlay(draft, selected, curve_report=None):
    output = preview_features(draft, curve_report)
    linework = [feature("changed_boc", geometry, profile["segment_id"], road_id=profile["road_id"],
                        evidence_class=profile.get("evidence_class", "direct"),
                        qc_state=profile.get("qc_state", "supported"),
                        width_mismatch_m=profile.get("width_mismatch_m", 0.0),
                        max_shift_m=profile["maximum_displacement_m"])
                for profile in selected for geometry in profile["corrected_boc"]]
    # Draw the pre-correction position too, so a shifted section reads as a before/after pair.
    linework.extend(feature("original_boc_section", geometry, profile["segment_id"], road_id=profile["road_id"])
                    for profile in selected for geometry in profile.get("original_boc", ()))
    output["features"].extend(linework)
    return output


STATION_REASONS = (
    ("modeled_width_conflict", "visible edge spacing differs from the supplied width by more than {limit:.1f} m"),
    ("no_left_candidate", "the left curb edge was not visible (trees, shadow or vehicles)"),
    ("no_right_candidate", "the right curb edge was not visible (trees, shadow or vehicles)"),
    ("no_candidates_either_side", "no curb edge was found on either side"),
    ("pair_not_selected_by_tracking", "edge pairs were not consistent along the road"),
    ("no_eligible_pair", "edge pairs failed the width or score checks"),
)


def outcome_notes(summary, counts, limit):
    """Plain-language account of what changed, what was verified, and why the rest stayed unproven."""
    notes = []
    unreadable = counts.get("window_unavailable_windows", 0)
    if unreadable:
        notes.append(f"{unreadable} of {unreadable + counts.get('tracked_windows', 0)} windows could not be read "
                     "because the aerial imagery could not be retrieved, so nothing was checked there. "
                     "Run Stage 2 again, or upload a permitted GeoTIFF.")
    if summary["corrected_sections"]:
        notes.append(f"{summary['corrected_length_m']:.0f} m in {summary['corrected_sections']} section(s) moved "
                     "toward the visible curbs; the supplied BOC width is unchanged.")
    if summary["width_mismatch_sections"]:
        notes.append(f"{summary['width_mismatch_length_m']:.0f} m of that uses a balanced placement because the visible "
                     "road is narrower or wider than the supplied width; review it before use.")
    if summary["aligned_length_m"]:
        notes.append(f"{summary['aligned_length_m']:.0f} m was checked and is already aligned, so it was left alone.")
    stations = {key: value for key, value in counts.items()
                if not key.endswith("_windows") and key != "outside_modeled_approach"}
    total = sum(stations.values())
    unproven = total - stations.get("paired", 0) - stations.get("paired_width_mismatch", 0)
    reasons = sorted(((stations.get(key, 0), text) for key, text in STATION_REASONS), reverse=True)
    reasons = [f"{100*count/total:.0f}% of stations: {text.format(limit=limit)}" for count, text in reasons
               if total and count/total >= .03][:3]
    if total and unproven and reasons:
        notes.append("Where no correction was proven: " + "; ".join(reasons) + ".")
    return notes


def save_optional_diagnostics(directory, evidence, stations, metric, settings):
    """Publish diagnostics independently so a saved comparison remains usable."""
    warnings = []
    documents = (
        ("reference.geojson", bundle(evidence)),
        ("stations.json", {"pixel_convention": "zero_based_native_col_row_centers",
                           "engineering_crs": metric, "refinement": asdict(settings), "windows": stations}),
    )
    for name, document in documents:
        try:
            write_document(directory / name, document)
        except (OSError, TypeError, ValueError, MemoryError):
            logging.getLogger(__name__).exception("Could not publish Stage 2 %s for %s", name, directory.name)
            warnings.append(name)
    return warnings


class Comparison:
    def __init__(self, server, runs, root, run, approach="classical", settings=RefinementSettings(),
                 max_road_gap_m=ROAD_GAP_LIMIT_M, max_width_mismatch_m=MAX_WIDTH_MISMATCH_M):
        self.server = server
        self.runs = runs
        self.base = runs / run
        self.run = run
        self.approach = approach
        self.settings = settings
        self.max_road_gap_m = max_road_gap_m
        self.max_width_mismatch_m = max_width_mismatch_m
        self.patches = TemporaryPatches()
        self.window_images = OrderedDict()
        self.window_image_bytes = 0
        self.google_views = OrderedDict()
        self.google_bytes = 0
        self.google_lock = Lock()
        self.id = uuid4().hex
        self.directory = root / run / "automatic" / self.id
        self.lock = Lock()
        self.thumbnail = None
        self.started = perf_counter()
        self.revision = 0
        self.state = {"status": "running", "job": self.id, "stage": "starting",
                      "message": "Preparing Stage 2.", "approach": approach,
                      "refinement": asdict(settings),
                      "model_status": MODEL_BLOCKER if approach == "native_subpixel" else None}
        self.worker = Thread(target=self.execute, daemon=True, name=f"stage2-{self.id[:8]}")

    def progress(self, phase, message, thumbnail=None, imagery=None, **extra):
        with self.lock:
            self.state.update(stage=phase, message=message, **extra)
            milestones = self.state.get("phases_seen", ())
            if phase not in milestones:
                self.state["phases_seen"] = [*milestones, phase]
            if imagery is not None:
                self.state["imagery"] = imagery
                self.thumbnail = thumbnail
                self.revision += 1
                self.state["image_revision"] = self.revision if thumbnail else None

    def snapshot(self):
        with self.lock:
            snapshot = self.state.copy()
            if snapshot["status"] == "running":
                snapshot["elapsed_s"] = round(perf_counter() - self.started)
            return snapshot

    def complete(self, payload):
        write_document(self.directory / "status.json", payload)
        write_document(self.directory.parent / "latest.json", {"job": self.id})
        with self.lock:
            self.state = payload

    def execute(self):
        try:
            self.directory.mkdir(parents=True, exist_ok=False)
            result = self.run_comparison()
            latest = self.snapshot()
            self.complete({**latest, "status": "success", "stage": "complete", **result})
        except Exception as error:
            logging.getLogger(__name__).exception("Stage 2 comparison %s failed", self.id)
            last = self.snapshot()
            result = {**last, "status": "failure", "stage": "failed", "failed_stage": last["stage"],
                      "message": str(error) if isinstance(error, ValueError) else
                      "Stage 2 could not complete. The saved base layout is available."}
            try:
                report = self.directory / "report.json"
                if not report.exists():
                    write_document(report, {"base_run": self.run, "status": "failure",
                                            "message": result["message"], "stage": result["stage"]})
                result["report_available"] = True
                self.complete(result)
            except OSError:
                with self.lock:
                    self.state = result

    def google_view(self, window, satellite):
        """The serialized Google-versus-NAIP comparison for one window, or None without its patch.

        Captures run one at a time, which bounds Google API use and lets repeated views hit the memory-only cache.
        """
        with self.google_lock:
            body = self.google_views.get(window)
            if body is not None:
                self.google_views.move_to_end(window)
                return body
            with self.lock:
                patch = self.patches.get(window)
            if patch is None:
                return None
            body = json.dumps(compare_window(patch, satellite), allow_nan=False).encode()
            self.google_views[window] = body
            self.google_bytes += len(body)
            while self.google_bytes > GOOGLE_VIEW_LIMIT and len(self.google_views) > 1:
                self.google_bytes -= len(self.google_views.popitem(last=False)[1])
            return body

    def remember_window(self, strip, diagnostic):
        raw = raster_thumbnail(strip)
        if raw is None:
            return
        images = {"raw": raw}
        analysis = diagnostic.get("candidate_analysis", {})
        selected = analysis.get("selected")
        recipes = [attempt["strategy"] for attempt in analysis.get("attempts", [])
                   if attempt["strategy"] in VARIANTS and attempt.get("result") in
                   {"native_gain", "insufficient_native_gain", "native_pair_regression",
                    "native_individual_edge_disagreement"}]
        recipe = selected if selected in recipes else next(iter(recipes), None)
        if recipe:
            try:
                display_strip = enhanced(strip, recipe)
            except cv2.error:
                display_strip = strip
            if display_strip is not strip:
                display = raster_thumbnail(display_strip)
                if display:
                    images["enhanced"] = display
        diagnostic["window_views"] = {"enhanced_recipe": recipe if "enhanced" in images else None,
                                      "enhanced_selected": recipe == selected and "enhanced" in images}
        with self.lock:
            for view, image in images.items():
                self.window_images[strip.window.id, view] = image
                self.window_image_bytes += len(image)
            while self.window_image_bytes > 12_000_000:
                _, removed = self.window_images.popitem(last=False)
                self.window_image_bytes -= len(removed)

    def run_comparison(self):
        started = perf_counter()
        data = read_run(self.base)
        if data.get("alignment"):
            raise ValueError("Open the original Stage 1 layout for comparison.")
        metric = data["crs"]
        geo = Transformer.from_crs(metric, 4326, always_xy=True)
        boundary = project_boundary(data, metric)
        fingerprint = run_fingerprint(self.base)
        self.progress("source", "Finding authorized aerial imagery for the drafting area.")
        stack = RasterStack([*configured_sources(), RasterSource()], metric,
                            geo.transform_bounds(*boundary.bounds))
        self.progress("imagery", f"Selected {stack.info['source']} for processing.",
                      source=stack.info["source"])
        experimental = self.approach == "native_subpixel"
        evidence, stations = [], []

        def record(strip, rows):
            features, details = collect(strip, rows, geo)
            evidence.extend(features)
            stations.append(details)
            strip.native = None

        def remember_native(patch):
            with self.lock:
                self.patches.add(patch)

        network = {} if experimental else None
        sections, windows, excluded = scan(data, stack, metric, geo, boundary, self.progress,
                                           native_result=record if experimental else None, settings=self.settings,
                                           network=network, window_view=self.remember_window,
                                           native_preview=remember_native,
                                           max_road_gap_m=self.max_road_gap_m,
                                           max_width_mismatch_m=self.max_width_mismatch_m)
        proposals = [entry for row in sections for entry in row["proposals"]]
        self.progress("validation", "Validating correction width, movement and road-network conflicts.",
                      road=None, road_index=None, window_id=None)
        candidates = select_comparable_sections(proposals)
        automatic_checks = shared_profile_checks(data, candidates)
        selected = [item for item in candidates if not any(automatic_checks[item["segment_id"]].values())]
        if fingerprint != run_fingerprint(self.base):
            raise ValueError("The Stage 1 draft changed while imagery was processing. Run Stage 2 again.")

        curve_report = None
        draft = None
        error = None
        if selected:
            self.progress("rebuild", "Rebuilding validated BOC sections in a separate comparison draft.")
            review = {"mode": "automatic_comparison", "batch_id": self.id, "source": stack.info,
                      "accepted_sections": [item["segment_id"] for item in selected]}
            draft_id = self.server.start_boc_alignment(self.run, profiles=selected, reference=review)
            with self.server.lock:
                job = self.server.jobs[draft_id]
            if job.process.wait() != 0:
                raise ValueError("The proposed BOC could not be verified in CAD. The base layout remains available.")
            draft = self.runs / draft_id
            self.progress("curves", "Checking curb returns against the corrected BOC approaches.")
            curve_options = {"refine_evidence": partial(refine_points, metric, self.settings)} if experimental else {}
            curve_report = refine(draft, None, source=stack.info["source"], acquire=reference_acquirer(stack),
                                  **curve_options)
            curve_report["base_run_fingerprint"] = run_fingerprint(draft)
            decisions = {item["curve_id"]: {"action": "accepted"} for item in curve_report["curves"]
                         if item["status"] == "suggested"}
            if decisions:
                try:
                    payload = export_approved(draft, curve_report, decisions)
                except ValueError as exc:
                    error = str(exc)
                    for item in curve_report["curves"]:
                        if item["status"] == "suggested":
                            item["status"] = "uncertain"
                            item["reason"] = "The combined native ARC export needs review."
                    curve_report["summary"]["low_confidence"] += len(decisions)
                    curve_report["summary"]["suggested_refinements"] = 0
                    payload = None
                if payload:
                    (self.directory / "comparison.dxf").write_bytes(payload)
            if not (self.directory / "comparison.dxf").exists():
                copyfile(draft / "da_drafting.dxf", self.directory / "comparison.dxf")
        elif not proposals:
            self.progress("curves", "No BOC correction supported both tangent approaches.")

        applied = sum(item["length_m"] for item in selected)
        corrected_count = len(selected)
        observed = sum(row["observed_length_m"] for row in sections)
        total = sum(row["eligible_length_m"] for row in sections)
        actual_sources = sorted({window["source"] for window in windows})
        balanced = [item for item in selected if item.get("evidence_class") == "width_mismatch_balanced"]
        summary = {"corrected_sections": corrected_count, "proposed_sections": len(proposals),
                   "corrected_length_m": applied, "observed_length_m": observed,
                   "eligible_length_m": total, "unavailable_windows": sum(
                       row["status"] == "uncertain" for row in sections),
                   "uncertain_windows": sum(row["status"] != "review" for row in sections),
                   "refined_curves": (curve_report or {}).get("summary", {}).get("suggested_refinements", 0),
                   "width_mismatch_sections": len(balanced),
                   "width_mismatch_length_m": sum(item["length_m"] for item in balanced),
                   "aligned_length_m": sum(entry["length_m"] for row in sections
                                           for entry in row.get("retained_aligned", ())),
                   "inferred_gap_length_m": sum(item.get("inferred_length_m", 0.0) for item in selected),
                   "width_mismatch_limit_m": self.max_width_mismatch_m,
                   "imagery_sources": actual_sources, "processing_time_s": round(perf_counter()-started, 2)}
        review_trials = [trial for row in sections for trial in row.get("review_trials", [])]
        if experimental:
            summary["review_trial_sections"] = len(review_trials)
            summary["junction_trial_count"] = sum(item["qc_state"] != "network_conflict" for item in network["junction_trials"])
            summary["junction_conflict_count"] = sum(item["qc_state"] == "network_conflict" for item in network["junction_trials"])
        road_diagnostics = defaultdict(Counter)
        for row in sections:
            diagnostic = row["diagnostics"]
            counts = road_diagnostics[row["road_id"]]
            counts[diagnostic["status"] + "_windows"] += 1
            counts.update(diagnostic.get("core_station_counts", {}))
        da_diagnostics = Counter()
        for counts in road_diagnostics.values():
            da_diagnostics.update(counts)
        summary["notes"] = outcome_notes(summary, da_diagnostics, self.max_width_mismatch_m)
        self.progress("publishing", "Publishing the corrected map, DXF and detection report.")
        if draft:
            write_document(self.directory / "comparison.geojson", comparison_overlay(draft, selected, curve_report))
        write_document(self.directory / "report.json", {
            "diagnostics": {"da": dict(da_diagnostics),
                            "roads": {road: dict(counts) for road, counts in sorted(road_diagnostics.items())}},
            "base_run": self.run, "base_fingerprint": fingerprint, "image_source": stack.info,
            "approach": self.approach, "model_status": MODEL_BLOCKER if experimental else None,
            "refinement": asdict(self.settings),
            "source_windows": windows, "excluded_roads": excluded, "results": sections,
            "review_trial_limits": (asdict(LIMITS) | {"road_gap_m": self.max_road_gap_m}) if experimental else None,
            "stage_two_limits": {"max_width_mismatch_m": self.max_width_mismatch_m, "bridge_gap_m": BRIDGE_GAP_M,
                                 "bridge_shift_tolerance_m": BRIDGE_SHIFT_TOLERANCE_M,
                                 "supplied_width_is_authoritative": True},
            "network_analysis": network,
            "automatic_validation": automatic_checks,
            "comparison_sections": [item["segment_id"] for item in selected],
            "summary": summary, "curves": curve_report, "curve_export_note": error,
            "quality": "Imagery-derived comparison with no independent ground-accuracy measurement.",
        })
        diagnostic_warnings = []
        if experimental:
            try:
                for index, trial in enumerate(network["junction_trials"]):
                    layer = "junction_conflict" if trial["qc_state"] == "network_conflict" else "junction_trial"
                    evidence.append(feature(layer, trial["geometry"], f"junction-trial-{index}",
                                            road_id=trial["road_id"], target_road_id=trial["target_road_id"],
                                            qc_state=trial["qc_state"]))
                for trial in review_trials:
                    evidence.extend(feature("review_trial", geometry, trial["segment_id"],
                                            strategy=trial["strategy"], qc_state=trial["qc_state"])
                                    for geometry in trial["corrected_boc"])
                fitted = {(station["image_window_id"], station["station_m"]): station["lateral_displacement_m"]
                          for section in selected for station in section["stations"]}
                for window in stations:
                    for station in window["stations"]:
                        station["proposed_shift_m"] = fitted.get((window["id"], station["station_m"]))
                for item in preview_features(self.base)["features"]:
                    kind = item["properties"]["kind"]
                    if kind in {"boc", "curve"}:
                        item["properties"]["kind"] = f"original_{kind}"
                        evidence.append(item)
                diagnostic_warnings = save_optional_diagnostics(self.directory, evidence, stations, metric, self.settings)
            except Exception:
                logging.getLogger(__name__).exception("Could not prepare optional Stage 2 diagnostics for %s", self.id)
                diagnostic_warnings = ["reference.geojson", "stations.json"]
        if draft:
            review_note = (f" {len(balanced)} of them use a balanced width-mismatch placement and need review."
                           if balanced else "")
            message = (f"Stage 2 complete. {corrected_count} corrected sections ({applied:.1f} m) are highlighted "
                       f"on the map.{review_note}")
        elif review_trials:
            message = f"Stage 2 complete. {len(review_trials)} proposals are available for review."
        else:
            unreadable = da_diagnostics.get("window_unavailable_windows", 0)
            if sections and unreadable == len(sections):
                message = ("Stage 2 could not retrieve aerial imagery for this area, so nothing was checked. "
                           "Run Stage 2 again.")
            else:
                message = "Stage 2 complete. No road section passed the automatic correction checks."
                if unreadable:
                    message += f" {unreadable} of {len(sections)} windows could not be read; run Stage 2 again to retry them."
        return {"changed": bool(draft), "summary": summary, "report_available": True,
                "diagnostic_warnings": diagnostic_warnings, "message": message}


def saved_status(directory):
    latest = directory / "latest.json"
    if not latest.is_file():
        return {"status": "idle"}
    job = json.loads(latest.read_bytes())["job"]
    result = json.loads((directory / job / "status.json").read_bytes())
    result.pop("image_revision", None)
    return result


def serve_google_compare(handler, current, job_id, window):
    """Capture Google for one yellow box, only once the engineer has confirmed they may analyse it."""
    if handler.headers.get("X-Imagery-Permission") != "analyze":
        handler.send_json(403, {"error": "Confirm that your Google Maps Platform terms allow analysing this imagery."})
        return
    satellite = handler.server.google_satellite
    if not satellite.endpoint:
        handler.send_json(503, {"error": "Google Satellite is not configured. Set GOOGLE_MAPS_API_KEY."})
        return
    if not current or current.id != job_id:
        handler.send_json(404, {"error": "The temporary processing crop is unavailable."})
        return
    try:
        body = current.google_view(window, satellite)
    except GoogleCaptureError as error:
        handler.send_json(502, {"error": str(error)})
        return
    except Exception:
        logging.getLogger(__name__).exception("Google comparison failed for %s", window)
        handler.send_json(500, {"error": "The Google comparison could not be computed for this window."})
        return
    if body is None:
        handler.send_json(404, {"error": "The temporary processing crop is unavailable."})
    else:
        handler.send_data(200, body, "application/json")


def dispatch(handler, runs, root, match):
    run, job_id, artifact = match.groups()
    if not (runs / run / "da_drafting.dxf").is_file():
        handler.send_json(404, {"error": "Complete the Stage 1 layout first."})
        return
    path = root / run / "automatic"
    query = parse_qs(urlsplit(handler.path).query)
    if artifact == "field.json":
        handle_field(handler, runs, run, path / job_id, write_document)
        return
    if artifact in {"review.json", "approved.dxf"}:
        handle_review(handler, runs, run, path / job_id, job_id, artifact, write_document)
        return
    if handler.command == "POST" and job_id is None:
        approaches = query.get("approach", ["classical"])
        if len(approaches) != 1 or approaches[0] not in {"classical", "native_subpixel"}:
            handler.send_json(400, {"error": "Choose a supported Stage 2 approach."})
            return
        if handler.headers.get("Content-Length", "0") != "0":
            handler.send_json(400, {"error": "Stage 2 selects imagery automatically for the saved DA."})
            return
        try:
            max_road_gap = float(query.get("max_road_gap_m", [str(ROAD_GAP_LIMIT_M)])[0])
            if not ROAD_GAP_LIMIT_M <= max_road_gap <= 800:
                raise ValueError("Set a review gap limit between 60 and 800 m.")
            max_mismatch = float(query.get("max_width_mismatch_m", [str(MAX_WIDTH_MISMATCH_M)])[0])
            if not 0 <= max_mismatch <= 4:
                raise ValueError("Set the allowed width mismatch between 0 and 4 m.")
            mode = query.get("mode", ["quadratic" if approaches[0] == "native_subpixel" else "none"])[0]
            settings = RefinementSettings(
                mode=mode, disagreement_px=float(query.get("disagreement_px", [".65"])[0]),
                min_contrast=float(query.get("min_contrast", ["10"])[0]),
                max_displacement_px=float(query.get("max_displacement_px", ["2"])[0]),
                diagnostics=query.get("diagnostics", ["1"])[0] != "0",
            )
        except ValueError as exc:
            handler.send_json(400, {"error": str(exc)})
            return
        approach = "classical" if settings.mode == "none" else "native_subpixel"
        with handler.server.stage_compare_lock:
            current = handler.server.stage_comparisons.get(run)
            if current and current.snapshot()["status"] == "running":
                handler.send_json(202, current.snapshot())
                return
            if any(job.snapshot()["status"] == "running"
                   for job in handler.server.stage_comparisons.values()):
                handler.send_json(409, {"error": "Another Stage 2 comparison is processing."})
                return
            handler.server.stage_comparisons.clear()
            current = Comparison(handler.server, runs, root, run, approach, settings, max_road_gap_m=max_road_gap,
                                 max_width_mismatch_m=max_mismatch)
            handler.server.stage_comparisons[run] = current
            current.worker.start()
        handler.send_json(202, current.snapshot())
        return

    if handler.command != "GET":
        handler.send_json(405, {"error": "Choose a Stage 2 comparison action."})
        return
    with handler.server.stage_compare_lock:
        current = handler.server.stage_comparisons.get(run)
    if job_id is None:
        handler.send_json(200, current.snapshot() if current else saved_status(path))
        return
    if artifact == "google-compare.json":
        serve_google_compare(handler, current, job_id, query.get("window", [""])[0])
        return
    if artifact == "station.png":
        image = None
        if current and current.id == job_id:
            try:
                window = query["window"][0]
                column, row = (int(query[key][0]) for key in ("column", "row"))
            except (ValueError, KeyError):
                handler.send_json(400, {"error": "Supply a native window, column and row."})
                return
            with current.lock:
                image = current.patches.crop(window, column, row)
        if image:
            handler.send_data(200, image, "image/png")
        else:
            handler.send_json(404, {"error": "The temporary native patch is unavailable."})
        return
    if artifact == "footprint.png":
        patch = None
        if current and current.id == job_id:
            window = query.get("window", [""])[0]
            with current.lock:
                patch = current.patches.get(window)
        image = footprint_preview(patch) if patch is not None else None
        if image:
            handler.send_data(200, image, "image/png")
        else:
            handler.send_json(404, {"error": "The temporary processing crop is unavailable."})
        return
    if artifact == "window.jpg":
        image = None
        if current and current.id == job_id:
            key = (query.get("window", [""])[0], query.get("view", [""])[0])
            with current.lock:
                image = current.window_images.get(key)
        if image:
            handler.send_data(200, image, "image/jpeg")
        else:
            handler.send_json(404, {"error": "The temporary window image is unavailable."})
        return
    if artifact == "image.jpg":
        image = None
        if current and current.id == job_id:
            with current.lock:
                image = current.thumbnail
        if image:
            handler.send_data(200, image, "image/jpeg")
        else:
            handler.send_json(404, {"error": "No temporary imagery preview is available."})
        return
    file = path / job_id / artifact
    if not file.is_file():
        handler.send_json(404, {"error": "This Stage 2 output is unavailable."})
        return
    if artifact == "comparison.dxf":
        handler.send_data(200, file.read_bytes(), "application/dxf", "Stage_2_comparison.dxf")
    elif artifact == "report.json":
        handler.send_data(200, file.read_bytes(), "application/json", "Stage_2_detection_report.json")
    elif artifact == "stations.json":
        handler.send_data(200, file.read_bytes(), "application/json")
    else:
        handler.send_data(200, file.read_bytes(), "application/geo+json")
