"""Evaluate a saved Stage 2 comparison against independent curb measurements."""
import json
from collections import defaultdict
from math import isfinite

import numpy as np
from pyproj import Transformer
from shapely import transform
from shapely.geometry import shape

from engine.boc.alignment import axes_by_road, edge_offsets
from engine.boc.web import read_run
from engine.curve_refinement.review import run_fingerprint
from engine.curve_refinement.web import read_body
from engine.imagery_reference.strips import frames
from engine.imagery_reference.trial_approval import trial_catalog, review_state


DEFAULT_THRESHOLDS = {"median_m": .25, "p95_m": .50, "min_stations": 20, "min_roads": 2}


def positive_number(value, label):
    if type(value) not in (int, float) or not isfinite(value) or value <= 0:
        raise ValueError(f"{label} must be a positive finite number.")
    return value


def evaluate(data, profiles_by_name, reference, thresholds):
    if not isinstance(reference, dict) or reference.get("kind") not in {"surveyed", "engineer_reviewed"}:
        raise ValueError("Use independent surveyed or engineer-reviewed BOC references.")
    source = reference.get("source")
    if not isinstance(source, str) or not source.strip():
        raise ValueError("Identify the independent reference source.")
    rows = reference.get("stations")
    if not isinstance(rows, list) or not 1 <= len(rows) <= 5000:
        raise ValueError("Supply 1?5,000 independent reference stations.")
    median_limit = positive_number(thresholds.get("median_m"), "Median tolerance")
    p95_limit = positive_number(thresholds.get("p95_m"), "P95 tolerance")
    if median_limit > p95_limit:
        raise ValueError("Median tolerance cannot exceed P95 tolerance.")
    for key in ("min_stations", "min_roads"):
        if type(thresholds.get(key)) is not int or not 1 <= thresholds[key] <= 5000:
            raise ValueError("Minimum reference counts must be integers from 1 to 5,000.")

    def layer(name):
        return axes_by_road([{"road": item["properties"]["road"], "geometry": shape(item["geometry"])}
                             for item in data[name]["features"]], data["crs"])

    axes, edges = layer("centerlines"), layer("edges")
    project = Transformer.from_crs(4326, data["crs"], always_xy=True).transform
    predictions = {name: defaultdict(list) for name in profiles_by_name}
    for name, profiles in profiles_by_name.items():
        for profile in profiles:
            samples = profile["stations"]
            paths = [transform(shape(item), project, interleaved=False) for item in profile["corrected_boc"]]
            predictions[name][profile["road_id"], profile["axis_part"]].append(
                (samples[0]["station_m"], samples[-1]["station_m"], paths, samples))
    outcomes = {name: [] for name in ("stage_1", *profiles_by_name)}
    keys = set()
    for row in rows:
        try:
            road, part, station = row["road"], row.get("axis_part", 0), row["station_m"]
            right_truth, left_truth = row["right_shift_m"], row["left_shift_m"]
            location = road, part, station
            if (type(part) is not int or part < 0 or type(station) not in (int, float)
                    or not isfinite(station) or not 0 <= station <= axes[road][part].length
                    or location in keys or any(type(value) not in (int, float) or not isfinite(value)
                                              for value in (right_truth, left_truth))):
                raise ValueError("Invalid or duplicate reference station.")
            center, normal, _ = frames(axes[road][part], [station])
            right, left = edge_offsets(edges[road], center[0], normal[0])
        except (KeyError, ValueError, IndexError, TypeError, AttributeError) as error:
            raise ValueError("Each reference needs a unique road, axis_part, station_m, right_shift_m and left_shift_m on the Stage 1 model.") from error
        keys.add(location)
        truth = np.array([right_truth, left_truth])
        original = np.array([-right, left])
        outcomes["stage_1"].append((np.abs(truth), "retained"))
        for name, profiles in predictions.items():
            matches = [i for i in profiles[road, part] if i[0] <= station <= i[1]]
            if len(matches) != 1:
                outcomes[name].append((np.abs(truth), "ambiguous" if matches else "retained"))
                continue
            _, _, paths, samples = matches[0]
            closest = min(samples, key=lambda sample: abs(sample["station_m"]-station))
            try:
                r, l = edge_offsets(paths, center[0], normal[0])
            except ValueError:
                outcomes[name].append((np.abs(truth), "ambiguous"))
                continue
            kind = closest.get("evidence_type", "direct")
            outcomes[name].append((np.abs(np.array([-r, l])-original-truth), kind))

    stats = {}
    road_count = len({road for road, _, _ in keys})
    sufficient = len(rows) >= thresholds["min_stations"] and road_count >= thresholds["min_roads"]
    baseline = np.array([errors for errors, _ in outcomes["stage_1"]])
    for name, results in outcomes.items():
        errors = np.array([error for error, _ in results])
        median, p95 = map(float, np.percentile(errors, [50, 95]))
        kinds = defaultdict(int)
        for _, kind in results:
            kinds[kind] += 1
        worse = np.any(errors > baseline + .05, axis=1)
        stats[name] = {"median_m": median, "p95_m": p95, "worse_station_count": int(worse.sum()),
                       "evidence_station_counts": dict(kinds),
                       "meets_thresholds": (median <= median_limit and p95 <= p95_limit
                                             and not kinds["ambiguous"]) if sufficient else None}
    return {"source": source, "reference_kind": reference["kind"], "stations": len(rows), "roads": road_count,
            "thresholds": thresholds, "sufficient_reference_coverage": sufficient, "layouts": stats}


def handle_field(handler, runs, run, directory, save):
    path = directory / "field-validation.json"
    if handler.command == "GET":
        handler.send_json(200, json.loads(path.read_bytes()) if path.is_file() else {"status": "awaiting_references"})
        return
    if handler.command != "POST":
        handler.send_json(405, {"error": "Use POST to evaluate independent references."})
        return
    if handler.headers.get("Origin") not in (None, "http://" + handler.headers.get("Host", "")):
        handler.send_json(403, {"error": "Open Stage 2 in the local workbench."})
        return
    if handler.headers.get_content_type() != "application/json":
        handler.send_json(415, {"error": "Submit reference measurements as JSON."})
        return
    try:
        body = json.loads(read_body(handler, 2 * 1024 * 1024))
        if not isinstance(body, dict) or not isinstance(body.get("thresholds"), dict):
            raise ValueError("Provide references and explicit evaluation thresholds.")
        report = json.loads((directory / "report.json").read_bytes())
        if report.get("base_fingerprint") != run_fingerprint(runs / run) or "comparison_sections" not in report:
            raise ValueError("Run Stage 2 on the current draft before field validation.")
        selected = set(report["comparison_sections"])
        proposals = {"comparison": [p for section in report["results"] for p in section["proposals"]
                                    if p["segment_id"] in selected]}
        record = directory / "qc-decisions.json"
        if record.is_file():
            review = json.loads(record.read_bytes())
            if review_state(handler.server, runs, review) == "ready":
                catalog = trial_catalog(report)
                proposals["qc_approved"] = [catalog[i] for i in review["accepted_sections"]]
        result = evaluate(read_run(runs / run), proposals, body.get("reference"), body["thresholds"])
        result["status"] = "evaluated"
        with handler.server.stage_compare_lock:
            save(path, result)
        handler.send_json(200, result)
    except (OSError, ValueError, UnicodeError, KeyError) as error:
        handler.send_json(422, {"error": str(error)})
