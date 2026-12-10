"""Turn reviewed curb evidence into smooth, local, fixed-width BOC proposals."""
from dataclasses import replace
from types import SimpleNamespace

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.optimize import LinearConstraint, minimize
from shapely import transform
from shapely.geometry import LineString, Point, mapping

from engine.imagery_reference.tracking import WIDTH_MATCH, describe_candidates

#: Shared with ``profile_validation``, which rejects profiles that change faster between stations.
MAX_CORRECTION_JUMP_M = .25
MAX_CORRECTION_RATE = .22
MAX_OFFSET = 3.5
MAX_RATE = .19
MAX_GAP = 2.5
#: An unobserved stretch up to this long may join two observed groups that report the same shift. The CAD splice
#: needs zero shift at both ends of a section, so fragmenting a consistent stretch caps the displacement it can
#: realize at roughly one taper length.
BRIDGE_GAP_M = 12.0
BRIDGE_SHIFT_TOLERANCE_M = .6
BRIDGE_FLANK = 5
MASKED = "Outside the valid straight-approach mask."


def step_limits(steps):
    """Largest change between consecutive stations that both the fit and the shared validator accept.

    The validator caps the change by a jump limit and a rate limit, so a fit built on the rate alone fails
    validation whenever stations are more than a metre or two apart, as they are across a bridged gap.
    """
    return .98*np.minimum(np.minimum(MAX_CORRECTION_JUMP_M, MAX_CORRECTION_RATE*steps), MAX_RATE*.72*steps)


def profile_fit(distances, observed, weights, gsd):
    ds = np.diff(distances)
    scale = max(.14, .6*gsd)
    valid = np.isfinite(observed)
    observed = np.nan_to_num(observed)
    weight = np.where(valid, weights, 0)

    def objective(offsets):
        residual = (offsets-observed)/scale
        robust = np.sqrt(1+residual**2)
        loss = float(np.sum(weight*(robust-1)*scale**2))
        slope = np.diff(offsets)/ds
        curvature = np.diff(slope)
        excess = np.maximum(np.abs(slope)-MAX_RATE*.70, 0)
        loss += .035*sum(offsets**2) + 1.8*sum(curvature**2) + 5*sum(excess**2)
        gradient = weight*(offsets-observed)/robust + .07*offsets
        slopes = 10*excess*np.sign(slope)
        slopes[1:] += 3.6*curvature
        slopes[:-1] -= 3.6*curvature
        gradient[1:] += slopes/ds
        gradient[:-1] -= slopes/ds
        return loss, gradient

    bounds = [(0, 0) if index in (0, 1, len(distances)-2, len(distances)-1)
              else (-MAX_OFFSET, MAX_OFFSET) for index in range(len(distances))]
    limits = step_limits(ds)
    if len(distances) <= 200:
        constraint = LinearConstraint(np.diff(np.eye(len(distances)), axis=0), -limits, limits)
        # SLSQP needs about one iteration per station; the default limit of 100 drops long, clean groups.
        result = minimize(objective, np.zeros(len(distances)), jac=True, bounds=bounds,
                          constraints=constraint, method="SLSQP",
                          options={"ftol": 1e-8, "maxiter": max(200, 5*len(distances))})
    else:
        result = minimize(objective, np.zeros(len(distances)), jac=True, bounds=bounds, method="L-BFGS-B")
    if not result.success:
        raise ValueError("The robust displacement fit did not converge.")
    # Limit local rates with bounded sweeps for long profiles without a dense constraint matrix.
    fitted = result.x.copy()
    for before, after in ((range(1, len(fitted)-2), -1), (range(len(fitted)-2, 1, -1), 1)):
        for index in before:
            previous = index + after
            delta = limits[min(index, previous)]
            fitted[index] = np.clip(fitted[index], fitted[previous]-delta, fitted[previous]+delta)
    fitted[[0, 1, -2, -1]] = 0
    rate = np.max(np.abs(PchipInterpolator(distances, fitted).derivative()(np.linspace(
        distances[0], distances[-1], max(10, len(distances)*4)))))
    if rate > MAX_RATE:
        return fitted * (MAX_RATE/rate)
    return fitted


def groups(rows, strip):
    current = []
    for item in rows:
        if item["pair"] is None:
            continue
        distance = strip.stations[item["column"]]
        if current and distance - strip.stations[current[-1]["column"]] > MAX_GAP:
            yield current
            current = []
        current.append(item)
    if current:
        yield current


def spans(rows, strip, bridge=BRIDGE_GAP_M):
    """Join observed groups across a short unobserved stretch when both flanks report the same shift.

    Stretches hidden by trees or shadow are bridged; stretches masked as junction or approach geometry are not,
    and fragments too small to judge never anchor a bridge.
    """
    stations = lambda item: strip.stations[item["column"]]
    masked = np.asarray([row.get("reason") == MASKED for row in rows], dtype=bool)
    where = {id(row): index for index, row in enumerate(rows)}
    joined = []
    for group in groups(rows, strip):
        if len(group) < BRIDGE_FLANK:
            continue
        if joined:
            previous = joined[-1]
            gap = stations(group[0]) - stations(previous[-1])
            between = masked[where[id(previous[-1])]:where[id(group[0])]+1].any()
            before = np.median([item["pair"].shift_m for item in previous[-BRIDGE_FLANK:]])
            after = np.median([item["pair"].shift_m for item in group[:BRIDGE_FLANK]])
            if gap <= bridge and not between and abs(before-after) <= BRIDGE_SHIFT_TOLERANCE_M:
                previous.extend(group)
                continue
        joined.append(list(group))
    return joined


def feature(kind, geom, section, **properties):
    return {"type": "Feature", "geometry": geom,
            "properties": {"kind": kind, "segment_id": section, **properties}}


def as_geo(geometry, to_geo):
    return mapping(transform(geometry, to_geo.transform, interleaved=False))


def reference_layers(strip, rows, to_geo):
    segment = strip.window.id
    features = []
    for row in rows:
        column = row["column"]
        along = float(strip.stations[column])
        if not strip.window.start <= along <= strip.window.end:
            continue
        for side, candidates in enumerate(row["sides"]):
            for candidate in candidates:
                xy = strip.ground(column, candidate.offset_m)
                fields = {"side": "left" if side else "right", "station_m": along,
                          "score": candidate.score, "interpretation": candidate.interpretation}
                features.append(feature("pixel_candidate", as_geo(Point(xy), to_geo), segment, **fields))
        if row["pair"] is None:
            features.append(feature("uncertain", as_geo(Point(strip.centers[column]), to_geo), segment,
                                    station_m=along, reason=row["reason"]))
    for sequence in groups(rows, strip):
        used = [item for item in sequence if strip.window.start <= strip.stations[item["column"]] <= strip.window.end]
        if len(used) < 2:
            continue
        right = np.asarray([strip.ground(item["column"], item["pair"].right.offset_m) for item in used])
        left = np.asarray([strip.ground(item["column"], item["pair"].left.offset_m) for item in used])
        center = (right+left)/2
        for coordinates, kind in ((right, "detected_right"), (left, "detected_left"), (center, "reference_midpoint")):
            features.append(feature(kind, as_geo(LineString(coordinates), to_geo), segment))
        parts = np.diff(center, axis=0)
        angles = np.diff(np.unwrap(np.arctan2(parts[:, 1], parts[:, 0])))
        strong = np.flatnonzero((np.abs(angles) > .08) & (np.abs(angles) < .4))
        for index in strong[::3]:
            features.append(feature("possible_bend", as_geo(LineString(center[index:index+3]), to_geo), segment))
    return {"type": "FeatureCollection", "features": features}


def observation_quality(strip, rows):
    window = strip.window
    core = [item for item in rows if window.start <= strip.stations[item["column"]] <= window.end]
    quality = {
        "eligible_length_m": float(window.end-window.start),
        "stations_examined": len(core),
        "paired_stations": sum(item["pair"] is not None for item in core),
        "observed_length_m": sum(float(strip.stations[seq[-1]["column"]]-strip.stations[seq[0]["column"]])
                                 for seq in groups(core, strip)),
    }
    return core, quality


def corrections(strip, rows, to_geo, *, solve=None):
    window = strip.window
    decisions, aligned = [], []
    core, quality = observation_quality(strip, rows)
    tolerance = max(.24, 1.15*strip.gsd)
    retention = max(.15, .50*strip.gsd)
    for number, group in enumerate(spans(core, strip), 1):
        first = strip.stations[group[0]["column"]]
        last = strip.stations[group[-1]["column"]]
        if len(group) < 7 or last-first < 6:
            continue
        # Restrict the correction to the observed span, tapering back to the original alignment.
        columns = np.asarray([item["column"] for item in group])
        distances = strip.stations[columns]
        gaps = [[float(a), float(b)] for a, b in zip(distances[:-1], distances[1:]) if b-a > MAX_GAP]
        shifts = np.asarray([item["pair"].shift_m for item in group])
        weights = np.asarray([item["pair"].score for item in group])
        try:
            fit = (solve or profile_fit)(distances, shifts, weights, strip.gsd)
        except ValueError:
            continue
        interior = slice(2, -2)
        residual = float(np.median(np.abs(shifts[interior]-fit[interior])))
        if residual > max(.25, 1.05*strip.gsd):
            continue
        if np.percentile(np.abs(fit), 90) <= retention:
            # Validated as already aligned: report it, but make no gratuitous movement.
            aligned.append({"road_id": window.road, "window_id": window.id, "axis_part": window.part,
                            "window_ids": sorted({item.get("origin_window", window.id) for item in group}),
                            "range_m": [float(first), float(last)], "length_m": float(last-first),
                            "p90_shift_m": float(np.percentile(np.abs(fit), 90))})
            continue
        base = strip.centers[columns]
        moved = base + fit[:, None]*strip.normals[columns]
        tangents = np.gradient(moved, distances, axis=0)
        lengths = np.linalg.norm(tangents, axis=1)
        if np.min(lengths) < .75:
            continue
        n = np.column_stack((-tangents[:, 1], tangents[:, 0])) / lengths[:, None]
        n[[0, -1]] = strip.normals[columns[[0, -1]]]
        expected = strip.expected[columns]
        if getattr(window, "allow_curved_approach", False):
            rotation = np.unwrap(np.arctan2(n[:, 1], n[:, 0]))
            curvature = np.abs(np.diff(rotation)) / np.linalg.norm(np.diff(moved, axis=0), axis=1)
            reach = np.maximum(np.abs(expected[:-1]).max(axis=1), np.abs(expected[1:]).max(axis=1))
            if not np.isfinite(curvature).all() or np.any(curvature * reach >= .85):
                continue
        left, right = moved+expected[:, 1, None]*n, moved+expected[:, 0, None]*n
        lines = [LineString(coordinates) for coordinates in (right, left, moved)]
        if any(not line.is_simple or not window.boundary.buffer(.01).covers(line) for line in lines
               ) or lines[0].intersects(lines[1]):
            continue
        width = expected[:, 1]-expected[:, 0]
        check = np.max(np.abs(np.linalg.norm(left-right, axis=1)-width))
        if check > .001:
            continue
        records = []
        for index, (item, column) in enumerate(zip(group, columns)):
            selected = item["pair"]
            original = list(to_geo.transform(*base[index]))
            records.append({"station_id": f"{window.id}:{int(column)}",
                            "station_m": float(distances[index]), "original_boc_midpoint": original,
                            "suggested_boc_midpoint": list(to_geo.transform(*moved[index])),
                            "recorded_boc_width_m": float(width[index]),
                            "corrected_boc_width_m": float(np.linalg.norm(left[index]-right[index])),
                            "lateral_displacement_m": float(fit[index]),
                            "right_evidence": (list(to_geo.transform(*strip.ground(column, selected.right.offset_m)))
                                               if selected.right is not None else None),
                            "left_evidence": (list(to_geo.transform(*strip.ground(column, selected.left.offset_m)))
                                              if selected.left is not None else None),
                            "evidence_quality": float(weights[index]), "native_gsd_m": item.get("origin_gsd", strip.gsd),
                            "image_window_id": item.get("origin_window", window.id),
                            "evidence_type": "direct" if selected.kind == WIDTH_MATCH else "width_mismatch_balanced",
                            "observed_width_error_m": float(selected.width_error_m),
                            "validation_status": "width_checked"})
        observed_gap = float(np.median([record["observed_width_error_m"] for record in records]))
        balanced = abs(observed_gap) > tolerance
        section = f"{window.id}-c{number}"
        decisions.append({
            "road_id": window.road, "segment_id": section, "window_id": window.id,
            "window_ids": sorted({item.get("origin_window", window.id) for item in group}),
            "axis_part": window.part, "length_m": float(last-first),
            # The visible corridor minus the supplied width. The drawing keeps the supplied width, so a
            # gap beyond the exact-width tolerance means a balanced placement that needs engineer review.
            "evidence_class": "width_mismatch_balanced" if balanced else "direct",
            "width_mismatch_m": observed_gap,
            "width_mismatch_fraction": sum(record["evidence_type"] != "direct" for record in records)/len(records),
            "inferred_gaps_m": gaps, "inferred_length_m": float(sum(b-a for a, b in gaps)),
            "qc_state": "review_required" if balanced else "supported",
            "recommended_action": "review_alignment", "validation_status": "geometry_checked",
            "dependencies": ["BOC midpoint", "BOC edges", "BOC dimensions", "curb return approaches"],
            "maximum_displacement_m": float(np.max(np.abs(fit))), "median_residual_m": residual,
            "maximum_width_error_m": float(check), "native_gsd_m": strip.gsd,
            "original_boc": [as_geo(LineString(base+expected[:, side, None]*strip.normals[columns]), to_geo)
                             for side in (0, 1)],
            "corrected_boc": [as_geo(line, to_geo) for line in lines[:2]],
            "corrected_midpoint": as_geo(lines[2], to_geo), "stations": records,
        })
    return {"window_id": window.id, "road_id": window.road, **quality,
            "status": "review" if decisions else "retained_or_uncertain", "proposals": decisions,
            "retained_aligned": aligned}


def stitched_outcomes(strips_and_tracks, to_geo):
    """Join evidence across grid seams before fitting a continuous shift profile."""
    grouped = {}
    results = {}
    for strip, rows in strips_and_tracks:
        core, quality = observation_quality(strip, rows)
        plan = strip.window
        results[plan.id] = {"window_id": plan.id, "road_id": plan.road, **quality,
                            "status": "retained_or_uncertain", "proposals": [], "retained_aligned": []}
        group = grouped.setdefault((plan.road, plan.part), [])
        group.extend((float(strip.stations[item["column"]]), strip, item) for item in core)
    for observations in grouped.values():
        if not observations:
            continue
        retained = []
        for entry in sorted(observations, key=lambda item: item[0]):
            if not retained or entry[0] - retained[-1][0] > .2:
                retained.append(entry)
        plan = retained[0][1].window
        keys = [item[1].window.id for item in retained]
        arrays = {}
        for name in ("centers", "normals", "expected"):
            arrays[name] = np.asarray([getattr(strip, name)[item["column"]]
                                       for _, strip, item in retained])
        series = SimpleNamespace(
            window=replace(plan, id=plan.id.rsplit("-s", 1)[0], start=retained[0][0], end=retained[-1][0]),
            stations=np.asarray([item[0] for item in retained]),
            gsd=max(strip.gsd for _, strip, _ in retained), **arrays)
        series.ground = lambda column, offset: series.centers[column] + offset*series.normals[column]
        rows = [{**item, "column": index, "origin_window": keys[index], "origin_gsd": strip.gsd}
                for index, (_, strip, item) in enumerate(retained)]
        result = corrections(series, rows, to_geo)
        for item in result["proposals"]:
            destination = results[item["window_ids"][0]]
            destination["status"] = "review"
            destination["proposals"].append(item)
        for item in result["retained_aligned"]:
            results[item["window_ids"][0]]["retained_aligned"].append(item)
    return list(results.values())


def station_detail(strip, row):
    column = row["column"]
    color = strip.image[:, column]
    values = .299*color[:, 0]+.587*color[:, 1]+.114*color[:, 2]
    return {"station_m": float(strip.stations[column]), "offset_m": strip.offsets.tolist(),
            "intensity": values.round(2).tolist(), "valid": strip.valid[:, column].tolist(),
            "modeled_offsets_m": [float(value) if np.isfinite(value) else None for value in strip.expected[column]],
            "right_candidates": describe_candidates(row["sides"][0]),
            "left_candidates": describe_candidates(row["sides"][1]),
            "width_error_m": row["pair"].width_error_m if row["pair"] else None,
            "selected_shift_m": row["pair"].shift_m if row["pair"] else None, "reason": row["reason"]}
