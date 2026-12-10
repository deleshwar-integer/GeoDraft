"""Conservative placement hypotheses for the Stage 2 review report."""
from collections import defaultdict
from dataclasses import dataclass, replace
from itertools import groupby
from types import SimpleNamespace

import numpy as np

from engine.imagery_reference.optimizer import corrections
from engine.imagery_reference.tracking import WIDTH_MISMATCH, Pair


@dataclass(frozen=True)
class TrialLimits:
    max_width_mismatch_m: float = 1.25
    max_shift_m: float = 1.0
    max_gap_m: float = 8.0
    min_edge_score: float = .55
    ambiguity_margin: float = .10


LIMITS = TrialLimits()


def placement(strip, row, limits):
    if row["pair"] is not None:
        return "direct", row["pair"]
    column = row["column"]
    right, left = row["sides"]
    if not np.isfinite(strip.expected[column]).all() or row["pairs"]:
        return "unsupported", None
    r0, l0 = strip.expected[column]
    width = l0 - r0
    credible = [
        edges[0] if edges and edges[0].score >= limits.min_edge_score
        and (len(edges) == 1 or edges[0].score - edges[1].score >= limits.ambiguity_margin)
        else None
        for edges in (right, left)
    ]
    r, l = credible
    if r is not None and l is not None:
        error = l.offset_m - r.offset_m - width
        shift = ((r.offset_m - r0) + (l.offset_m - l0)) / 2
        if max(.24, 1.15 * strip.gsd) < abs(error) <= limits.max_width_mismatch_m:
            if abs(shift) <= limits.max_shift_m:
                return "balanced_width_mismatch", Pair(r, l, shift, error, min(r.score, l.score), WIDTH_MISMATCH)
    if r is not None and not left:
        shift = r.offset_m - r0
        if abs(shift) <= limits.max_shift_m:
            return "right_edge_only", Pair(r, None, shift, 0, r.score)
    if l is not None and not right:
        shift = l.offset_m - l0
        if abs(shift) <= limits.max_shift_m:
            return "left_edge_only", Pair(None, l, shift, 0, l.score)
    if not right and not left:
        return "no_visible_candidates", None
    return "unsupported", None


def interpolate_long_gap(distances, observed, weights, gsd):
    """Interpolate consistent bracket medians with bounded smooth approaches."""
    span = distances[-2] - distances[1]
    if span < 20:
        raise ValueError("The extended correction needs room for smooth tapers.")
    n = 12
    left, right = np.median(observed[:n]), np.median(observed[-n:])
    start, end = distances[n-1], distances[-n]
    if end <= start:
        raise ValueError("The extended correction requires separate anchor groups.")
    position = np.clip((distances-start)/(end-start), 0, 1)
    center = left + position*(right-left)
    taper = min(9.0, span/2)
    factor = np.clip(np.minimum(distances-distances[1], distances[-2]-distances)/taper, 0, 1)
    return center * factor**2 * (3-2*factor)


def review_proposals(strip, rows, geographic, limits=LIMITS, *, gap_anchors=6):
    """Fit short, internally consistent hypotheses using the existing geometry checks."""
    plan = strip.window
    core = [row for row in rows if plan.start <= strip.stations[row["column"]] <= plan.end]
    candidates = [placement(strip, row, limits) for row in core]
    columns = [row["column"] for row in core]
    for kind, members in groupby(range(len(core)), key=lambda i: candidates[i][0]):
        indices = list(members)
        if kind != "no_visible_candidates":
            continue
        first, last = indices[0] - 1, indices[-1] + 1
        if first < gap_anchors-1 or last+gap_anchors-1 >= len(core):
            continue
        anchors = candidates[first-gap_anchors+1:first+1] + candidates[last:last+gap_anchors]
        if any(label != "direct" for label, _ in anchors):
            continue
        shifts = [pair.shift_m for _, pair in anchors]
        start, end = strip.stations[columns[first]], strip.stations[columns[last]]
        if not 2.5 < end - start <= limits.max_gap_m or max(shifts) - min(shifts) > (.15 if gap_anchors > 6 else .25):
            continue
        if max(map(abs, shifts)) > limits.max_shift_m:
            continue
        for i in indices:
            fraction = (strip.stations[columns[i]] - start) / (end - start)
            shift = shifts[gap_anchors-1] + fraction * (shifts[gap_anchors] - shifts[gap_anchors-1])
            candidates[i] = ("short_gap_inference", Pair(None, None, shift, 0, .40))

    results = []
    for kind, members in groupby(range(len(core)), key=lambda i: candidates[i][0]):
        indices = list(members)
        if kind in {"direct", "unsupported", "no_visible_candidates"}:
            continue
        if kind == "short_gap_inference":
            # Include the verified flanks in the fit so the short inferred span can be tapered.
            indices = list(range(indices[0] - gap_anchors, indices[-1] + gap_anchors + 1))
        shifts = [candidates[i][1].shift_m for i in indices]
        if max(shifts) - min(shifts) > .35:
            continue
        observations = [{**core[i], "pair": candidates[i][1]} for i in indices]
        by_station = {float(strip.stations[columns[i]]): candidates[i] for i in indices}
        solver = interpolate_long_gap if kind == "short_gap_inference" and gap_anchors > 6 else None
        for proposal in corrections(strip, observations, geographic, solve=solver)["proposals"]:
            if proposal["maximum_displacement_m"] > limits.max_shift_m:
                continue
            observed_errors = []
            for station in proposal["stations"]:
                evidence_type, hypothesis = by_station[station["station_m"]]
                station["evidence_type"] = evidence_type
                if evidence_type != "short_gap_inference":
                    observed_errors.append((abs(hypothesis.shift_m),
                                            abs(hypothesis.shift_m - station["lateral_displacement_m"])))
            before, after = np.median(observed_errors, axis=0)
            if not np.isfinite(after) or before - after < max(.05, .25 * strip.gsd):
                continue
            proposal["observed_placement_error_m"] = {
                "median_before": float(before),
                "median_after": float(after),
                "station_count": len(observed_errors),
                "reference": "image-supported placement hypotheses",
            }
            proposal["segment_id"] = f"{proposal['segment_id']}-trial-{indices[0]}"
            proposal["recommended_action"] = "review_trial"
            proposal["strategy"] = kind
            proposal["qc_state"] = "review_required"
            results.append(proposal)
    return results


ROAD_GAP_LIMIT_M = 60.0


def long_gap_trials(tracked, geographic, limits=LIMITS, *, max_gap=ROAD_GAP_LIMIT_M):
    """Evaluate unsupported spans across overlapping windows on each road part."""
    grouped = defaultdict(list)
    for strip, rows in tracked:
        for row in rows:
            column = row["column"]
            station = float(strip.stations[column])
            if strip.window.start <= station <= strip.window.end:
                grouped[strip.window.part].append((station, strip, row))
    results, assessments = [], []
    for entries in grouped.values():
        observations = []
        for entry in sorted(entries, key=lambda item: item[0]):
            if not observations or entry[0] - observations[-1][0] > .2:
                observations.append(entry)
        if not observations:
            continue
        positions = np.asarray([item[0] for item in observations])
        indices = [i for i, (_, _, row) in enumerate(observations) if row["pair"] is not None]
        plan = observations[0][1].window
        unsupported_ends = [(positions[0], positions[-1])] if not indices else [
            (positions[0], positions[indices[0]]), (positions[indices[-1]], positions[-1])]
        for start, end in unsupported_ends:
            if end - start > limits.max_gap_m:
                assessments.append({"road_id": plan.road, "axis_part": plan.part,
                                    "range_m": [float(start), float(end)], "length_m": float(end-start),
                                    "status": "retain_baseline", "reason": "no_bracketing_direct_evidence"})
        for first, last in zip(indices, indices[1:]):
            start, end = positions[[first, last]]
            length = end - start
            if length <= limits.max_gap_m:
                continue
            _, strip, _ = observations[first]
            diagnostic = {"road_id": strip.window.road, "axis_part": strip.window.part,
                          "range_m": [float(start), float(end)], "length_m": float(length),
                          "status": "retain_baseline"}
            assessments.append(diagnostic)
            if length > max_gap:
                diagnostic["reason"] = "exceeds_review_inference_budget"
                continue
            anchors = 12 if length > ROAD_GAP_LIMIT_M else 6
            if first < anchors-1 or last+anchors-1 >= len(observations):
                diagnostic["reason"] = "insufficient_anchor_support"
                continue
            # Missing windows or disjoint station grids cannot establish modeled width throughout a gap.
            segment = observations[first-anchors+1:last+anchors]
            if np.diff([entry[0] for entry in segment]).max() > 1.75:
                diagnostic["reason"] = "gap_in_station_geometry"
                continue
            plan = replace(strip.window, id=f"{strip.window.id}-gap-{first}",
                           start=segment[0][0], end=segment[-1][0])
            arrays = {}
            for name in ("centers", "normals", "expected"):
                arrays[name] = np.asarray([getattr(item, name)[row["column"]] for _, item, row in segment])
            series = SimpleNamespace(window=plan, stations=np.asarray([row[0] for row in segment]),
                                     gsd=max(item.gsd for _, item, _ in segment), **arrays)
            series.ground = lambda column, offset: series.centers[column] + offset*series.normals[column]
            rows = [{**row, "column": i, "origin_window": item.window.id, "origin_gsd": item.gsd}
                    for i, (_, item, row) in enumerate(segment)]
            trials = [item for item in review_proposals(series, rows, geographic,
                                                        replace(limits, max_gap_m=max_gap), gap_anchors=anchors)
                      if item["strategy"] == "short_gap_inference"]
            if trials:
                diagnostic["status"] = "review_trial"
                diagnostic["trial_ids"] = [item["segment_id"] for item in trials]
                for item in trials:
                    item["strategy"] = "road_gap_inference"
                    for station in item["stations"]:
                        if station["evidence_type"] == "short_gap_inference":
                            station["evidence_type"] = "road_gap_inference"
                results.extend(trials)
            else:
                diagnostic["reason"] = "conflicting_or_insufficient_evidence"
    return results, assessments
