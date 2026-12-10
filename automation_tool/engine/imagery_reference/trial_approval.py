"""Persist engineer decisions for a finished Stage 2 comparison and rebuild accepted BOCs."""
import json

from engine.boc.web import read_run
from engine.curve_refinement.review import run_fingerprint
from engine.curve_refinement.web import read_body
from engine.imagery_reference.profile_validation import shared_profile_checks


def trial_catalog(report):
    return {entry["segment_id"]: entry for window in report.get("results", [])
            for entry in window.get("review_trials", [])}


def review_state(server, runs, record):
    if not record.get("drawing_run"):
        return "decisions_saved"
    identifier = record["drawing_run"]
    with server.lock:
        job = server.jobs.get(identifier)
        code = job.process.poll() if job else None
    if code == 0 or job is None:
        return "ready" if (runs / identifier / "da_drafting.dxf").is_file() else "failed"
    return "running" if code is None else "failed"


def chosen_profiles(catalog, decisions):
    if not isinstance(decisions, dict) or not 0 < len(decisions) <= 300:
        raise ValueError("Submit decisions for up to 300 saved BOC trials.")
    if any(key not in catalog or vote not in ("accept", "reject") for key, vote in decisions.items()):
        raise ValueError("Choose accept or reject for a BOC trial in this comparison.")
    approved = [catalog[key] for key, vote in decisions.items() if vote == "accept"]
    spans = {}
    for profile in approved:
        if (profile.get("validation_status") != "geometry_checked"
                or profile.get("maximum_width_error_m", 1) > .001 or not profile.get("stations")
                or profile.get("network_conflicts")):
            raise ValueError("An accepted trial does not have valid fixed-width geometry.")
        stations = profile["stations"]
        scope = (profile["road_id"], profile["axis_part"])
        spans.setdefault(scope, []).append((stations[0]["station_m"], stations[-1]["station_m"]))
    for intervals in spans.values():
        intervals.sort()
        if any(a[1] > b[0]+.001 for a, b in zip(intervals, intervals[1:])):
            raise ValueError("Accepted BOC trials overlap. Choose one proposal per stretch.")
    return approved


def handle_review(handler, runs, run, directory, comparison, artifact, save):
    server = handler.server
    report_path = directory / "report.json"
    if not report_path.is_file():
        handler.send_json(404, {"error": "Finish the Stage 2 comparison first."})
        return
    report = json.loads(report_path.read_bytes())
    catalog = trial_catalog(report)
    path = directory / "qc-decisions.json"
    if handler.command == "GET":
        record = json.loads(path.read_bytes()) if path.is_file() else {}
        status = review_state(server, runs, record) if record else "unreviewed"
        if artifact == "approved.dxf":
            if status != "ready":
                handler.send_json(404, {"error": "The approved drawing is unavailable."})
                return
            payload = (runs / record["drawing_run"] / "da_drafting.dxf").read_bytes()
            handler.send_data(200, payload, "application/dxf", "Stage_2_QC_approved.dxf")
            return
        handler.send_json(200, {"status": status, "decisions": record.get("decisions", {}),
                                "trials": [{"id": key, "road": item["road_id"],
                                            "strategy": item["strategy"], "length_m": item["length_m"],
                                            "station_start_m": item["stations"][0]["station_m"],
                                            "station_end_m": item["stations"][-1]["station_m"],
                                            "network_conflicts": item.get("network_conflicts", [])}
                                           for key, item in catalog.items()]})
        return
    if handler.command != "POST" or artifact != "review.json":
        handler.send_json(405, {"error": "Submit decisions through the Stage 2 review endpoint."})
        return
    if handler.headers.get("Origin") not in (None, "http://" + handler.headers.get("Host", "")):
        handler.send_json(403, {"error": "Open Stage 2 in the local workbench."})
        return
    if handler.headers.get_content_type() != "application/json":
        handler.send_json(415, {"error": "Submit a JSON review ballot."})
        return
    try:
        complete = directory / "status.json"
        if not complete.is_file() or json.loads(complete.read_bytes()).get("status") != "success":
            raise ValueError("Finish the Stage 2 comparison before reviewing trials.")
        votes = json.loads(read_body(handler, 128 * 1024))
        if not isinstance(votes, dict):
            raise ValueError("Submit a JSON object with decisions.")
        decisions = votes.get("decisions")
        approved = chosen_profiles(catalog, decisions)
        if report.get("base_run") != run or report.get("base_fingerprint") != run_fingerprint(runs / run):
            raise ValueError("The Stage 1 draft changed. Run Stage 2 again before approving corrections.")
        with server.stage_compare_lock:
            existing = json.loads(path.read_bytes()) if path.is_file() else {}
            if existing and review_state(server, runs, existing) in {"running", "ready"}:
                if existing["decisions"] != decisions:
                    raise ValueError("This comparison already has an approved drawing. Rerun Stage 2 to revise it.")
                handler.send_json(200, {"status": review_state(server, runs, existing)})
                return
            review = {"mode": "stage_2_engineer_review", "batch_id": comparison, "decisions": decisions,
                      "accepted_sections": [item["segment_id"] for item in approved]}
            if approved:
                data = read_run(runs / run)
                checks = shared_profile_checks(data, approved)
                if any(any(findings.values()) for findings in checks.values()):
                    raise ValueError("The accepted trials failed shared width, movement, or network validation.")
                review["drawing_run"] = server.start_boc_alignment(run, profiles=approved, reference=review.copy())
            save(path, review)
        handler.send_json(202 if approved else 200, {"status": review_state(server, runs, review)})
    except (ValueError, UnicodeError) as error:
        handler.send_json(422, {"error": str(error)})
