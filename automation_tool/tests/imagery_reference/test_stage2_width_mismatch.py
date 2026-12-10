"""Balanced width-mismatch placement, shadow-edge rejection, gap bridging and validator-consistent fits."""
from collections import Counter
from threading import Thread
from types import SimpleNamespace

import numpy as np
import pytest
import requests

pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from pyproj import Transformer

from app import config, server
from engine.imagery_reference import automatic
from engine.imagery_reference.automatic import (Comparison, comparison_overlay, outcome_notes, scan,
                                                select_comparable_sections, window_diagnostics, write_document)
from engine.imagery_reference.optimizer import MASKED, corrections, profile_fit, spans, step_limits
from engine.imagery_reference.profile_validation import profile_failures
from engine.imagery_reference.strips import project_boundary
from engine.imagery_reference.tracking import (WIDTH_MATCH, WIDTH_MISMATCH, Edge, candidate_pairs, track,
                                               width_prior)
from tests.imagery_reference import test_imagery_reference as fixture
from tests.imagery_reference.test_imagery_reference import CRS, dataset_strip, source, synthetic_data

WEAK = "Paired boundary path is weak or discontinuous."


def proposals_for(tmp_path, **options):
    data, path = synthetic_data(tmp_path, obscured=False, **options.pop("fixture"))
    strip, to_geo = dataset_strip(data, path)
    rows = track(strip, **options)
    return strip, rows, corrections(strip, rows, to_geo)


def test_road_wider_than_the_supplied_width_gives_a_balanced_review_proposal(tmp_path):
    # The pavement is 9 m wide against a supplied BOC width of 8 m.
    strip, rows, report = proposals_for(tmp_path, fixture={"mismatch": .5})
    assert {row["pair"].kind for row in rows if row["pair"]} == {WIDTH_MISMATCH}
    proposal = report["proposals"][0]
    assert proposal["evidence_class"] == "width_mismatch_balanced"
    assert proposal["qc_state"] == "review_required"
    assert proposal["width_mismatch_m"] == pytest.approx(1.0, abs=.2)
    assert proposal["maximum_width_error_m"] < .001
    assert all(station["corrected_boc_width_m"] == pytest.approx(8, abs=1e-6) for station in proposal["stations"])
    assert all(station["evidence_type"] == "width_mismatch_balanced" for station in proposal["stations"])
    # Both BOCs move together with the corridor midpoint, as the exact-width case does.
    centre = min(proposal["stations"], key=lambda station: abs(station["station_m"] - 45))
    assert centre["lateral_displacement_m"] > .6


def test_narrower_road_is_balanced_the_other_way(tmp_path):
    _, _, report = proposals_for(tmp_path, fixture={"mismatch": -.5})
    proposal = report["proposals"][0]
    assert proposal["evidence_class"] == "width_mismatch_balanced"
    assert proposal["width_mismatch_m"] == pytest.approx(-1.0, abs=.2)
    assert proposal["maximum_width_error_m"] < .001


def test_exact_width_evidence_stays_direct_and_supported(tmp_path):
    _, rows, report = proposals_for(tmp_path, fixture={})
    assert {row["pair"].kind for row in rows if row["pair"]} == {WIDTH_MATCH}
    proposal = report["proposals"][0]
    assert proposal["evidence_class"] == "direct" and proposal["qc_state"] == "supported"
    assert abs(proposal["width_mismatch_m"]) < .24


def test_the_mismatch_limit_is_configurable(tmp_path):
    _, rows, report = proposals_for(tmp_path, fixture={"mismatch": .5}, max_width_mismatch_m=0)
    assert not any(row["pair"] for row in rows) and not report["proposals"]
    # A road 3 m wider than supplied is beyond the 2 m default but inside an explicit 3.5 m allowance.
    assert not proposals_for(tmp_path, fixture={"mismatch": 1.5})[2]["proposals"]
    wide = proposals_for(tmp_path, fixture={"mismatch": 1.5}, max_width_mismatch_m=3.5)[2]["proposals"]
    assert wide and wide[0]["width_mismatch_m"] == pytest.approx(3.0, abs=.4)
    assert wide[0]["maximum_width_error_m"] < .001


def test_window_diagnostics_separate_exact_and_mismatch_pairs(tmp_path):
    data, path = synthetic_data(tmp_path, mismatch=.5, obscured=False)
    strip, _ = dataset_strip(data, path)
    diagnostic = window_diagnostics(strip, track(strip))
    counts = diagnostic["core_station_counts"]
    assert counts["paired_width_mismatch"] > 100 and "paired" not in counts
    assert diagnostic["observed_width_gap_m"] == pytest.approx(1.0, abs=.2)
    assert diagnostic["width_mismatch_limit_m"] == 2.0
    refused = window_diagnostics(strip, track(strip, max_width_mismatch_m=0))["core_station_counts"]
    assert refused["modeled_width_conflict"] > 100 and "paired_width_mismatch" not in refused


def test_width_prior_prefers_the_real_corridor_over_a_shadow_edge_at_the_supplied_width():
    def edge(offset, score):
        return Edge(offset, score, 400, 40, 5, "visible_surface_edge")

    expected, gsd = np.array([-4.0, 4.0]), .6
    right, left, shadow = edge(-4.7, .55), edge(4.7, .55), edge(3.3, .75)
    plain = ([right], [left])
    shadowed = ([right], [left, shadow])
    # The real visible road is 1.4 m wider than supplied; a stronger shadow edge happens to fit exactly.
    assert candidate_pairs(shadowed, expected, gsd)[0].left is shadow
    rows = [{"pairs": candidate_pairs(shadowed if index % 6 == 0 else plain, expected, gsd)} for index in range(30)]
    prior = width_prior(rows, gsd)
    assert prior == pytest.approx(1.4, abs=.25)
    best = candidate_pairs(shadowed, expected, gsd, prior=prior)[0]
    assert best.left is left and best.kind == WIDTH_MISMATCH
    # Without a dominant gap the supplied width is trusted.
    assert width_prior([{"pairs": candidate_pairs(plain, np.array([-4.7, 4.7]), gsd)}] * 30, gsd) == 0


def test_pairs_beyond_the_mismatch_limit_stay_conflicts():
    def edge(offset):
        return Edge(offset, .8, 600, 60, 8, "visible_surface_edge")

    expected = np.array([-4.0, 4.0])
    assert not candidate_pairs(([edge(-5.6)], [edge(5.6)]), expected, .6)           # 3.2 m wider
    assert candidate_pairs(([edge(-5.6)], [edge(5.6)]), expected, .6, 3.5)
    assert candidate_pairs(([edge(-4.0)], [edge(4.0)]), expected, .6)[0].kind == WIDTH_MATCH


def validator_profile(distances, fit):
    return {"validation_status": "geometry_checked", "maximum_width_error_m": 0.0,
            "stations": [{"station_m": float(d), "lateral_displacement_m": float(v)} for d, v in zip(distances, fit)]}


def test_profile_fit_handles_a_long_noisy_group_and_meets_the_shared_validator():
    rng = np.random.default_rng(3)
    distances = np.cumsum(rng.choice([.6, .6, .6, 1.2, 1.8], 150))
    observed = -1.7 + rng.normal(0, .25, len(distances))
    observed[40:46] = 1.0                                       # a parked vehicle
    fit = profile_fit(distances, observed, np.full(len(distances), .5), .6)
    assert fit[0] == fit[-1] == 0 and fit.min() < -1.2
    assert not profile_failures(validator_profile(distances, fit))


def test_fit_stays_valid_across_a_bridged_gap():
    distances = np.concatenate((np.arange(0, 30, .75), np.arange(42, 75, .75)))
    fit = profile_fit(distances, np.full(len(distances), 1.5), np.full(len(distances), .5), .6)
    assert fit.max() > 1.0
    assert not profile_failures(validator_profile(distances, fit))
    assert np.all(np.abs(np.diff(fit)) <= step_limits(np.diff(distances)) + 1e-9)


def span_rows(*pieces):
    """Rows with pairs where a piece gives (start, stop, shift) and hidden stretches elsewhere."""
    stations = np.arange(0, 80, .75)
    rows = []
    for column, station in enumerate(stations):
        match = next((piece for piece in pieces if piece[0] <= station <= piece[1]), None)
        if match and match[2] != "masked":
            rows.append({"column": column, "pair": SimpleNamespace(shift_m=match[2]), "reason": None})
        else:
            rows.append({"column": column, "pair": None, "reason": MASKED if match else WEAK})
    return rows, SimpleNamespace(stations=stations)


def test_spans_bridge_a_hidden_gap_when_both_flanks_agree():
    rows, strip = span_rows((0, 20, 1.0), (27, 50, 1.1))
    joined = spans(rows, strip)
    assert len(joined) == 1 and len(joined[0]) == sum(row["pair"] is not None for row in rows)


@pytest.mark.parametrize("pieces", [
    ((0, 20, 1.0), (27, 50, -1.0)),                          # the flanks disagree
    ((0, 20, 1.0), (36, 60, 1.0)),                           # a 16 m gap is too long to infer across
    ((0, 20, 1.0), (21, 26, "masked"), (27, 50, 1.0)),       # junction or approach geometry never bridges
])
def test_spans_do_not_bridge_inconsistent_long_or_masked_gaps(pieces):
    rows, strip = span_rows(*pieces)
    assert len(spans(rows, strip)) == 2


def test_spans_ignore_fragments_too_small_to_judge():
    rows, strip = span_rows((0, 20, 1.0), (22, 23, -3.0), (27, 50, 1.0))
    joined = spans(rows, strip)
    assert len(joined) == 1 and all(row["pair"].shift_m > 0 for row in joined[0])


def test_aligned_sections_are_reported_without_moving(tmp_path, monkeypatch):
    monkeypatch.setattr(fixture, "truth", lambda x: np.zeros_like(x))
    _, _, report = proposals_for(tmp_path, fixture={})
    assert not report["proposals"]
    assert report["retained_aligned"] and report["retained_aligned"][0]["length_m"] > 40
    assert report["retained_aligned"][0]["p90_shift_m"] <= .3


def test_a_narrow_bump_is_not_reported_as_a_corrected_section(tmp_path, monkeypatch):
    monkeypatch.setattr(fixture, "truth", lambda x: np.maximum(0, .5*(1-np.abs(x+4)/2)))
    _, _, report = proposals_for(tmp_path, fixture={})
    assert not report["proposals"]


def test_scan_classifies_the_balanced_section_and_respects_the_setting(tmp_path):
    data, imagery = synthetic_data(tmp_path, mismatch=.5, obscured=False)
    geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    args = data, source(imagery), CRS, geo, project_boundary(data, CRS), lambda *args, **kwargs: None
    rows, _, _ = scan(*args)
    proposals = [item for row in rows for item in row["proposals"]]
    assert proposals and proposals[0]["evidence_class"] == "width_mismatch_balanced"
    assert select_comparable_sections(proposals) == proposals
    assert "paired_width_mismatch" in rows[0]["diagnostics"]["core_station_counts"]
    strict, _, _ = scan(*args, max_width_mismatch_m=0)
    assert not [item for row in strict for item in row["proposals"]]


def test_outcome_notes_explain_what_changed_and_why_the_rest_is_unproven():
    summary = {"corrected_sections": 2, "corrected_length_m": 180.0, "width_mismatch_sections": 1,
               "width_mismatch_length_m": 90.0, "aligned_length_m": 40.0}
    counts = {"paired": 100, "paired_width_mismatch": 60, "no_left_candidate": 70, "modeled_width_conflict": 50,
              "outside_modeled_approach": 500, "tracked_windows": 4}
    notes = outcome_notes(summary, counts, 2.0)
    text = " ".join(notes)
    assert "180 m in 2 section" in text and "supplied BOC width is unchanged" in text
    assert "90 m of that uses a balanced placement" in text and "40 m was checked and is already aligned" in text
    assert "25% of stations: the left curb edge was not visible" in text
    assert "more than 2.0 m" in text
    quiet = outcome_notes({**summary, "corrected_sections": 0, "width_mismatch_sections": 0, "aligned_length_m": 0},
                          {"paired": 100, "no_candidates_either_side": 100}, 2.0)
    assert not any("moved" in note for note in quiet) and "no curb edge was found" in quiet[0]


def test_comparison_overlay_marks_the_evidence_class_and_keeps_the_original_position(monkeypatch):
    monkeypatch.setattr(automatic, "preview_features", lambda *args: {"type": "FeatureCollection", "features": []})
    line = {"type": "LineString", "coordinates": [[0, 0], [1, 0]]}
    profile = {"segment_id": "r1-c1", "road_id": "Road", "corrected_boc": [line, line], "original_boc": [line, line],
               "maximum_displacement_m": 1.2, "evidence_class": "width_mismatch_balanced",
               "width_mismatch_m": 1.1, "qc_state": "review_required"}
    overlay = comparison_overlay("draft", [profile])
    assert Counter(item["properties"]["kind"] for item in overlay["features"]) == {
        "changed_boc": 2, "original_boc_section": 2}
    changed = [item["properties"] for item in overlay["features"] if item["properties"]["kind"] == "changed_boc"]
    assert all(item["evidence_class"] == "width_mismatch_balanced" and item["qc_state"] == "review_required"
               for item in changed)


def test_the_request_validates_and_forwards_the_allowed_width_mismatch(tmp_path, monkeypatch):
    run = "d" * 32
    (tmp_path / run).mkdir()
    (tmp_path / run / "da_drafting.dxf").write_bytes(b"existing-stage-one-drawing")
    monkeypatch.setattr(config, "RUNS", tmp_path)
    monkeypatch.setattr(config, "REFERENCE_RUNS", tmp_path / "references")
    seen = []

    def execute(self):
        seen.append(self.max_width_mismatch_m)
        write_document(self.directory / "report.json", {"corrected_sections": 0})
        return {"changed": False, "report_available": True, "message": "No supported corrections."}

    monkeypatch.setattr(Comparison, "run_comparison", execute)
    with server.Server(("127.0.0.1", 0)) as app:
        listener = Thread(target=app.serve_forever, daemon=True)
        listener.start()
        endpoint = f"http://127.0.0.1:{app.server_port}/api/runs/{run}/stage-2-comparison"
        try:
            for bad in ("9", "-1", "nan", "abc"):
                refused = requests.post(endpoint, params={"max_width_mismatch_m": bad}, timeout=5)
                assert refused.status_code == 400, bad
            assert "between 0 and 4" in requests.post(
                endpoint, params={"max_width_mismatch_m": "9"}, timeout=5).json()["error"]
            assert not seen and run not in app.stage_comparisons
            for value, expected in (("1.5", 1.5), ("0", 0.0), (None, 2.0)):
                params = {} if value is None else {"max_width_mismatch_m": value}
                assert requests.post(endpoint, params=params, timeout=5).status_code == 202
                app.stage_comparisons[run].worker.join(timeout=5)
                assert seen[-1] == expected
            assert len(seen) == 3
        finally:
            app.shutdown()
            listener.join(timeout=5)


def test_outcome_notes_say_when_imagery_could_not_be_read():
    summary = {"corrected_sections": 0, "corrected_length_m": 0.0, "width_mismatch_sections": 0,
               "width_mismatch_length_m": 0.0, "aligned_length_m": 0.0}
    notes = outcome_notes(summary, {"window_unavailable_windows": 3, "tracked_windows": 1}, 2.0)
    assert notes and notes[0].startswith("3 of 4 windows could not be read") and "nothing was checked" in notes[0]
    assert not outcome_notes(summary, {"tracked_windows": 4}, 2.0)


def test_unreadable_imagery_is_reported_per_window_not_as_unsupported_roads(tmp_path):
    data, _ = synthetic_data(tmp_path, obscured=False)
    geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    rows, _, _ = scan(data, source(tmp_path / "missing.tif"), CRS, geo, project_boundary(data, CRS),
                      lambda *args, **kwargs: None)
    assert rows and {row["status"] for row in rows} == {"uncertain"}
    assert {row["diagnostics"]["status"] for row in rows} == {"window_unavailable"}
