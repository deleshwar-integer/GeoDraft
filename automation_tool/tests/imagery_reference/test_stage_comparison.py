"""Regression checks for the automatic Stage 2 review path."""
from threading import Event, Thread

import pytest
import requests

pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from app import config, server
from engine.imagery_reference.automatic import Comparison, select_comparable_sections, write_document


def test_automatic_comparison_preserves_confidence_threshold():
    base = {"validation_status": "geometry_checked", "stations": [{}] * 7,
            "native_gsd_m": .15, "median_residual_m": .10, "maximum_width_error_m": .0001}
    width_conflict = {**base, "maximum_width_error_m": .01}
    displacement_conflict = {**base, "median_residual_m": .27}
    few_stations = {**base, "stations": [{}, {}, {}]}
    assert select_comparable_sections([base, width_conflict, displacement_conflict, few_stations]) == [base]


def test_single_stage2_request_and_report_for_unchanged_layout(tmp_path, monkeypatch):
    run = "e" * 32
    directory = tmp_path / run
    directory.mkdir()
    baseline = directory / "da_drafting.dxf"
    baseline.write_bytes(b"existing-stage-one-drawing")
    monkeypatch.setattr(config, "RUNS", tmp_path)
    monkeypatch.setattr(config, "REFERENCE_RUNS", tmp_path / "references")
    entered, release = Event(), Event()

    def execute(self):
        entered.set()
        assert release.wait(5)
        write_document(self.directory / "report.json", {"corrected_sections": 0})
        return {"changed": False, "report_available": True, "message": "No supported corrections."}

    monkeypatch.setattr(Comparison, "run_comparison", execute)
    with server.Server(("127.0.0.1", 0)) as app:
        listener = Thread(target=app.serve_forever, daemon=True)
        listener.start()
        endpoint = f"http://127.0.0.1:{app.server_port}/api/runs/{run}/stage-2-comparison"
        try:
            assert requests.get(endpoint, timeout=5).json()["status"] == "idle"
            assert requests.post(endpoint, json={"file": "manual"}, timeout=5).status_code == 400
            result = requests.post(endpoint, timeout=5)
            assert result.status_code == 202
            job = result.json()["job"]
            assert entered.wait(5)
            duplicate = requests.post(endpoint, timeout=5)
            assert duplicate.json()["job"] == job
            assert requests.get(endpoint, timeout=5).json()["status"] == "running"
            release.set()
            app.stage_comparisons[run].worker.join(timeout=5)
            complete = requests.get(endpoint, timeout=5).json()
            assert complete["status"] == "success"
            assert not complete["changed"]
            assert requests.get(f"{endpoint}/{job}/report.json", timeout=5).json()["corrected_sections"] == 0
            assert requests.get(f"{endpoint}/{job}/comparison.dxf", timeout=5).status_code == 404
            app.stage_comparisons.clear()
            assert requests.get(endpoint, timeout=5).json()["job"] == job
            assert baseline.read_bytes() == b"existing-stage-one-drawing"
        finally:
            release.set()
            app.shutdown()
            listener.join(timeout=5)


def test_trial_review_rejects_overlap_and_exports_only_accepted_profiles(tmp_path, monkeypatch):
    from engine.curve_refinement.review import run_fingerprint

    run, comparison, approved = ("1" * 32, "2" * 32, "3" * 32)
    base = tmp_path / run
    base.mkdir()
    baseline = base / "da_drafting.dxf"
    baseline.write_bytes(b"baseline")
    write_document(base / "report.json", {"metric_crs": "EPSG:32616"})
    for name in ("boundary", "plat_boc_centerlines", "plat_boc_edges"):
        write_document(base / (name + ".geojson"), {"type": "FeatureCollection", "features": []})
    references = tmp_path / "references"
    output = references / run / "automatic" / comparison
    output.mkdir(parents=True)
    geometry = {"type": "LineString", "coordinates": [[-87, 40], [-86.9999, 40]]}
    profile = {"segment_id": "first", "road_id": "Fixture", "axis_part": 0,
               "strategy": "left_edge_only", "validation_status": "geometry_checked",
               "maximum_width_error_m": 0, "length_m": 10,
               "stations": [{"station_m": i*10/6, "lateral_displacement_m": 0} for i in range(7)],
               "original_boc": [geometry], "corrected_boc": [geometry]}
    write_document(output / "report.json", {"base_run": run, "base_fingerprint": run_fingerprint(base),
                   "results": [{"review_trials": [profile, dict(profile, segment_id="second")]}]})
    write_document(output / "status.json", {"status": "success"})
    monkeypatch.setattr(config, "RUNS", tmp_path)
    monkeypatch.setattr(config, "REFERENCE_RUNS", references)

    def start(self, identifier, *, profiles, reference):
        assert identifier == run and profiles == [profile]
        assert reference["accepted_sections"] == ["first"]
        (tmp_path / approved).mkdir()
        (tmp_path / approved / "da_drafting.dxf").write_bytes(b"reviewed")
        return approved

    monkeypatch.setattr(server.Server, "start_boc_alignment", start)
    with server.Server(("127.0.0.1", 0)) as app:
        listener = Thread(target=app.serve_forever, daemon=True)
        listener.start()
        api = f"http://127.0.0.1:{app.server_port}/api/runs/{run}/stage-2-comparison/{comparison}"
        try:
            url = api + "/review.json"
            assert requests.get(url, timeout=5).json()["status"] == "unreviewed"
            assert requests.get(api + "/approved.dxf", timeout=5).status_code == 404
            assert requests.post(url, json={"decisions": {"first": "accept", "second": "accept"}},
                                 timeout=5).status_code == 422
            rejected = {"decisions": {"first": "reject"}}
            assert requests.post(url, json=rejected, timeout=5).json()["status"] == "decisions_saved"
            votes = {"decisions": {"first": "accept", "second": "reject"}}
            assert requests.post(url, json=votes, timeout=5).status_code == 202
            assert requests.post(url, json=votes, timeout=5).status_code == 200
            assert requests.get(api + "/approved.dxf", timeout=5).content == b"reviewed"
            assert baseline.read_bytes() == b"baseline"
        finally:
            app.shutdown()
            listener.join(timeout=5)


def test_optional_native_artifact_failure_keeps_other_outputs(tmp_path):
    from engine.imagery_reference.adaptive import RefinementSettings
    from engine.imagery_reference.automatic import save_optional_diagnostics

    write_document(tmp_path / "comparison.geojson", {"type": "FeatureCollection", "features": []})
    failure = save_optional_diagnostics(tmp_path, [{"properties": {"score": float("nan")}}],
                                        [], "EPSG:32616", RefinementSettings())
    assert failure == ["reference.geojson"]
    assert (tmp_path / "stations.json").is_file()
    assert (tmp_path / "comparison.geojson").is_file()
