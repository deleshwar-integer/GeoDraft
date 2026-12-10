"""Regression coverage for the Stage 2 condition-driven POC."""
from types import SimpleNamespace

import numpy as np
import pytest
from pyproj import Transformer
from shapely.geometry import LineString, box, mapping
from shapely import transform

pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from engine.imagery_reference import feature_analysis as analysis
from engine.imagery_reference.network_analysis import common_offset, disconnected_junctions
from engine.imagery_reference.review_trials import long_gap_trials
from engine.imagery_reference.strips import RoadWindow
from engine.imagery_reference.tracking import Edge, Pair


def edge(value):
    return Edge(value, .85, 900, 70, 10, "visible_surface_edge")


def paired_strip(start=0, end=30, window_id="window"):
    stations = np.arange(start, end + .01, .75)
    window = RoadWindow(window_id, "Fixture", 0, None, [], start, end, box(-10, -10, 100, 10), [], None)
    rgb = np.zeros((33, len(stations), 3), dtype=np.uint8)
    rgb[:, :, :] = (143, 173, 124)
    rgb[8:25] = (79, 86, 84)
    strip = SimpleNamespace(window=window, stations=stations, gsd=.12, image=rgb,
                            valid=np.ones(rgb.shape[:2], dtype=bool), offsets=np.linspace(-8, 8, 33),
                            centers=np.column_stack((stations, np.zeros(len(stations)))),
                            normals=np.tile([0., 1.], (len(stations), 1)),
                            expected=np.tile([-4., 4.], (len(stations), 1)))
    return strip


def observations(strip, missing):
    pair = Pair(edge(-3.5), edge(4.5), .5, 0, .85)
    return [{"column": i, "pair": None if missing(station) else pair,
             "pairs": [] if missing(station) else [pair],
             "sides": ([], []) if missing(station) else ([pair.right], [pair.left])}
            for i, station in enumerate(strip.stations)]


def test_surface_and_boundary_maps_use_different_evidence():
    strip = paired_strip()
    strip.valid[16, 5] = False
    rows = observations(strip, lambda station: False)
    maps, profiles = analysis.feature_maps(strip, rows)
    assert profiles
    assert maps["surface"][16, 10] > maps["surface"][3, 10]
    assert maps["boundary"][7:10, 10].max() > maps["boundary"][16, 10]
    assert np.isnan(maps["surface"][16, 5])
    missing, _ = analysis.feature_maps(strip, observations(strip, lambda station: True))
    assert missing["surface"] is None


def test_retry_requires_native_gain_and_rejects_regression():
    accepted, reason = analysis.assess({0: 0., 1: 0.}, {0: .5, 1: 0., 2: 0., 3: 0., 4: 0.})
    assert not accepted and reason == "native_pair_regression"
    assert analysis.assess({0: 0.}, {0: 0., 1: 0., 2: 0.}) == (False, "insufficient_native_gain")
    assert analysis.assess({0: 0.}, {0: 0., 1: 0., 2: 0., 3: 0.}) == (True, "native_gain")


def test_long_gap_uses_anchors_on_both_windows_and_bounds_inference():
    a = paired_strip(0, 30, "a")
    b = paired_strip(30, 60, "b")
    geo = Transformer.from_crs(32616, 4326, always_xy=True)
    missing = lambda distance: 21 < distance < 40
    proposals, diagnostics = long_gap_trials([(a, observations(a, missing)), (b, observations(b, missing))], geo)
    assert len(proposals) == 1 and diagnostics[0]["status"] == "review_trial"
    assert proposals[0]["window_ids"] == ["a", "b"]
    assert proposals[0]["maximum_width_error_m"] < .001
    inferred = [row for row in proposals[0]["stations"] if row["evidence_type"] == "road_gap_inference"]
    assert inferred and all(row["right_evidence"] is None and row["left_evidence"] is None for row in inferred)

    c = paired_strip(70.5, 90, "c")
    missing = lambda distance: 5 < distance < 80
    proposals, diagnostics = long_gap_trials([(a, observations(a, missing)), (c, observations(c, missing))], geo)
    assert not proposals
    assert any(item["reason"] == "exceeds_review_inference_budget" for item in diagnostics)


def test_registration_signal_uses_held_out_roads_and_keeps_controls_separate():
    truth = np.asarray([.8, -.5])
    source = "Fixture", "2025-01-01"
    normals = [[1, 0], [0, 1], [1/np.sqrt(2), 1/np.sqrt(2)]]
    samples = [(str(i), source, n, float(n @ truth), None)
               for i, n in enumerate(normals) for _ in range(8)]
    result = common_offset(samples)[0]
    assert result["status"] == "possible_common_offset"
    assert result["candidate_xy_m"] == pytest.approx(truth)
    assert result["independent_image_control_rmse_max_m"] is None
    assert not common_offset(samples[:16])


def test_disconnected_end_has_review_geometry_and_existing_connection_is_skipped():
    crs = 32616
    geo = Transformer.from_crs(crs, 4326, always_xy=True)
    x, y = 500000, 4500000
    through = LineString([(x+12, y-20), (x+12, y+20)])

    def data(end):
        approach = LineString([(x, y), (x+end, y)])
        return {"centerlines": {"features": [
            {"properties": {"road": str(i)}, "geometry": mapping(transform(line, geo.transform, interleaved=False))}
            for i, line in enumerate((approach, through))
        ]}}

    boundary = box(x-10, y-30, x+32, y+30)
    result = disconnected_junctions(data(10.5), crs, geo, boundary)
    assert len(result) == 1
    assert result[0]["gap_m"] == pytest.approx(1.5)
    assert result[0]["qc_state"] == "review_required"
    assert not disconnected_junctions(data(12), crs, geo, boundary)
    separated = data(10.5)
    separated["centerlines"]["features"][0]["properties"]["level"] = 0
    separated["centerlines"]["features"][1]["properties"]["level"] = 1
    conflict = disconnected_junctions(separated, crs, geo, boundary)[0]
    assert conflict["qc_state"] == "network_conflict"
    assert conflict["grade_check"] == "grade_conflict"

def test_runtime_retry_reduces_strength_and_revalidates_reused_recipe(monkeypatch):
    strip = paired_strip()
    strip.metadata = {"source": "Fixture", "acquisition_date": "2025-01-01"}
    raw = observations(strip, lambda station: station >= 3)
    weak = observations(strip, lambda station: station >= 6)
    calls = []
    monkeypatch.setattr(analysis, "NativeCandidateRefiner", lambda *args: object())
    monkeypatch.setattr(analysis, "enhanced", lambda strip, name: name)

    def track(recipe, **kwargs):
        calls.append(recipe)
        return weak if recipe.endswith("_gentle") else observations(strip, lambda station: True)

    monkeypatch.setattr(analysis, "track", track)

    def unexpected_read(plan):
        raise AssertionError("An accepted attempt should stop before the expanded read.")

    quality = {"dark_pixel_fraction": .5}
    _, rows, result, previous = analysis.analyze_candidates(strip, raw, None, quality, unexpected_read)
    assert rows is weak
    assert calls == ["shadow_clahe", "shadow_clahe_gentle"]
    assert result["attempts"][0]["result"] == "native_pair_regression"
    assert result["stop"] == "sufficient_gain"
    calls.clear()
    _, rows, result, _ = analysis.analyze_candidates(strip, raw, None, quality, unexpected_read, previous)
    assert rows is weak and calls == ["shadow_clahe_gentle"]
    assert result["attempts"][0]["result"] == "native_gain"


def test_runtime_retry_expands_at_most_once_and_retains_raw_on_no_gain(monkeypatch):
    from copy import copy

    strip = paired_strip()
    strip.metadata = {"source": "Fixture", "acquisition_date": "2025-01-01"}
    raw = observations(strip, lambda station: station >= 3)
    reads = []
    monkeypatch.setattr(analysis, "NativeCandidateRefiner", lambda *args: object())
    monkeypatch.setattr(analysis, "enhanced", lambda strip, name: name)
    monkeypatch.setattr(analysis, "track", lambda recipe, **kwargs: raw)

    def reread(plan):
        reads.append(plan.search_m)
        return copy(strip)

    output, rows, result, _ = analysis.analyze_candidates(strip, raw, None, {}, reread)
    assert reads == [analysis.EXPANDED_SEARCH_M]
    assert output is strip and rows is raw
    assert result["selected"] == "raw"
    assert result["stop"] == "no_further_gain"


def test_added_contact_with_adjacent_road_rejects_trial():
    from engine.imagery_reference.network_analysis import validate_trial_network

    crs = 32616
    geo = Transformer.from_crs(crs, 4326, always_xy=True)

    def chart(coords):
        points = [(500000+x, 4500000+y) for x, y in coords]
        return mapping(transform(LineString(points), geo.transform, interleaved=False))

    edge = {"properties": {"road": "Adjacent"}, "geometry": chart([(4, .5), (4, 2)])}
    data = {"centerlines": {"features": []}, "edges": {"features": [edge]}}
    trial = {"segment_id": "trial", "road_id": "Original",
             "original_boc": [chart([(0, 0), (8, 0)])], "corrected_boc": [chart([(0, 1), (8, 1)])]}
    assert validate_trial_network(data, crs, [trial])["trial"] == [
        {"reason": "new_contact_with_adjacent_road", "road": "Adjacent"}]
    trial["corrected_boc"] = trial["original_boc"]
    assert not validate_trial_network(data, crs, [trial])["trial"]


def test_nir_requires_verified_band_and_unchanged_rgb(tmp_path):
    from rasterio import open as open_raster
    from rasterio.transform import from_origin

    from engine.road_detail.imagery import read_area

    path = tmp_path / "spectral.tif"
    crs = 32616
    grid = from_origin(500000, 4500000, 1, 1)
    bands = np.tile(np.array([70, 80, 90, 210], dtype=np.uint8)[:, None, None], (1, 10, 10))
    with open_raster(path, "w", driver="GTiff", width=10, height=10, count=4, dtype="uint8",
                     transform=grid, crs=crs, photometric="RGB", ALPHA="NO") as dataset:
        dataset.write(bands)
    geo = Transformer.from_crs(crs, 4326, always_xy=True)
    bounds = geo.transform_bounds(500000, 4499990, 500010, 4500000)
    unknown = {}
    rgb, *_ = read_area(path, bounds, crs, spectral=unknown)
    assert unknown["nir_band"] is None and "ndvi" not in unknown
    with open_raster(path, "r+") as dataset:
        dataset.set_band_description(4, "Near infrared")
    identified = {}
    rgb2, *_ = read_area(path, bounds, crs, spectral=identified)
    assert np.array_equal(rgb, rgb2)
    assert identified["nir_band"] == 4
    assert np.allclose(identified["ndvi"], .5)


def test_context_marks_vegetation_inside_trial_road():
    from engine.imagery_reference.boundary_context import context_allows_review, context_flags

    strip = paired_strip()
    strip.image[:] = [50, 175, 50]
    strip.ndvi = None
    rows = observations(strip, lambda station: False)
    maps = {"surface": None, "boundary": np.ones(strip.valid.shape)}
    diagnostics, summary = context_flags(strip, rows, maps)
    assert summary["vegetation_on_interior"] == len(rows)
    assert not context_allows_review(diagnostics[5])


def test_seam_detects_fractional_origin_even_with_same_capture():
    from engine.imagery_reference.network_analysis import native_seams

    a, b = paired_strip(0, 30, "a"), paired_strip(30, 60, "b")
    a.metadata = {"source": "Fixture", "capture": "one", "raster_crs": "EPSG:32616",
                  "affine": [.5, 0, 500000, 0, -.5, 4500000]}
    b.metadata = {**a.metadata, "affine": [.5, 0, 500025, 0, -.5, 4500000]}
    assert native_seams([(a, []), (b, [])])[0]["compatible"]
    b.metadata["affine"][2] += .25
    seam = native_seams([(a, []), (b, [])])[0]
    assert not seam["compatible"]
    assert seam["fractional_origin_error_px"] == pytest.approx(.5)


def test_shared_profile_checks_reject_a_jump_with_valid_width():
    from engine.imagery_reference.profile_validation import profile_failures

    profile = {"validation_status": "geometry_checked", "maximum_width_error_m": .0005,
               "stations": [{"station_m": float(i), "lateral_displacement_m": i*.1} for i in range(7)]}
    assert not profile_failures(profile)
    profile["stations"][4]["lateral_displacement_m"] = .8
    assert profile_failures(profile) == ["correction_jump"]


def test_field_evaluation_measures_both_edges_using_saved_geometry():
    from engine.imagery_reference.field_validation import evaluate

    crs = 32616
    geo = Transformer.from_crs(crs, 4326, always_xy=True)

    def line(y):
        return mapping(transform(LineString([(500000, 4500000+y), (500020, 4500000+y)]),
                                 geo.transform, interleaved=False))

    def collection(*ys):
        return {"features": [{"properties": {"road": "Fixture"}, "geometry": line(y)} for y in ys]}

    data = {"crs": crs, "centerlines": collection(0), "edges": collection(-4, 4)}
    profile = {"road_id": "Fixture", "axis_part": 0, "stations": [{"station_m": 2}, {"station_m": 18}],
               "corrected_boc": [line(-3.5), line(4.5)]}
    reference = {"source": "Synthetic independent ground truth fixture", "kind": "surveyed",
                 "stations": [{"road": "Fixture", "station_m": m, "left_shift_m": .5, "right_shift_m": .5}
                              for m in (4, 8, 12, 16)]}
    thresholds = {"median_m": .15, "p95_m": .25, "min_stations": 4, "min_roads": 1}
    result = evaluate(data, {"comparison": [profile]}, reference, thresholds)
    assert not result["layouts"]["stage_1"]["meets_thresholds"]
    assert result["layouts"]["comparison"]["meets_thresholds"]
    assert result["layouts"]["comparison"]["p95_m"] == pytest.approx(0, abs=1e-6)
    thresholds["min_roads"] = 2
    assert evaluate(data, {}, reference, thresholds)["layouts"]["stage_1"]["meets_thresholds"] is None


def test_extended_gap_requires_stricter_bracketing():
    from engine.imagery_reference.profile_validation import profile_failures

    strip = paired_strip(0, 150)
    strip.window.boundary = box(-10, -10, 160, 10)
    geo = Transformer.from_crs(32616, 4326, always_xy=True)
    rows = observations(strip, lambda station: 20 < station < 121)
    rejected, diagnostic = long_gap_trials([(strip, rows)], geo)
    assert not rejected and diagnostic[0]["reason"] == "exceeds_review_inference_budget"
    proposed, _ = long_gap_trials([(strip, rows)], geo, max_gap=120)
    assert len(proposed) == 1
    assert proposed[0]["maximum_width_error_m"] <= .001
    ambiguous = observations(strip, lambda station: 5 < station < 121)
    assert not long_gap_trials([(strip, ambiguous)], geo, max_gap=150)[0]
    long_strip = paired_strip(0, 825)
    long_strip.window.boundary = box(-10, -10, 840, 10)
    long_rows = observations(long_strip, lambda station: 15 < station < 810)
    long_proposals, _ = long_gap_trials([(long_strip, long_rows)], geo, max_gap=800)
    assert len(long_proposals) == 1
    assert not profile_failures(long_proposals[0])
