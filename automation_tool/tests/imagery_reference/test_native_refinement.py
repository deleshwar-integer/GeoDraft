"""Regression coverage for fractional raster mapping and native estimator evidence."""
from dataclasses import replace

import numpy as np
import pytest
from affine import Affine
from pyproj import Transformer

from engine.imagery_reference.adaptive import Estimate, RefinementSettings, estimate_native, fuse
from engine.imagery_reference.native import NativePatch, PixelMapping
from engine.imagery_reference.subpixel import NativeCandidateRefiner, quadratic_peak
from engine.imagery_reference.raster import grid_cells
from engine.imagery_reference.strips import plan_windows, project_boundary, unwrap
from engine.imagery_reference.tracking import track
from test_imagery_reference import CRS, X, Y, source, synthetic_data


def test_fractional_mapping_with_rotated_affine_and_crs_roundtrip():
    affine = Affine(.12, .04, X, .03, -.17, Y)
    patch = NativePatch("test", np.zeros((6, 7, 3)), np.ones((6, 7), bool), affine, CRS, .17, {})
    mapping = PixelMapping(patch, "EPSG:26916")
    pixel = [2.125, 3.375]
    grid = mapping.ground(pixel)
    raster = affine @ (2.625, 3.875)
    expected = Transformer.from_crs(CRS, "EPSG:26916", always_xy=True).transform(*raster)
    assert grid == pytest.approx(expected, abs=1e-8)
    assert mapping.pixels(grid) == pytest.approx(pixel, abs=1e-7)


def test_quadratic_peak_has_subpixel_offset_and_rejects_flat_response():
    assert quadratic_peak(5., 10., 8.) == pytest.approx(3/14)
    assert quadratic_peak(10., 10., 10.) is None


@pytest.mark.parametrize("mode", ["zernike", "pae", "hybrid", "adaptive"])
def test_native_estimators_recover_a_fractional_pixel_and_reject_nodata(mode):
    origin = np.array([10., 10.])
    normal = np.array([0., 1.])
    # Ideal unit-square integration of a contrast step at row 10.25.
    brightness = 40 + 130*np.clip(np.indices((21, 21))[0]+.5-10.25, 0, 1)
    lab = np.repeat(brightness[..., None], 3, axis=-1)
    valid = np.ones((21, 21), bool)
    settings = RefinementSettings(mode=mode)
    def project(points):
        return points * [.13, .21]
    result, detail = estimate_native(lab, valid, origin, normal, settings, project)
    assert result is not None, detail
    assert result.pixel == pytest.approx([10, 10.25], abs=.2)
    assert all(estimate["valid"] for estimate in detail["estimates"])
    if mode in {"hybrid", "adaptive"}:
        assert detail["disagreement_m"] == pytest.approx(.21*detail["disagreement_px"])
    valid[9, 8] = False
    failed, report = estimate_native(lab, valid, origin, normal, settings, project)
    assert failed is None and all(not item["valid"] for item in report["estimates"])


def test_pae_measures_supported_curvature_and_does_not_force_it_on_a_line():
    origin = np.array([10., 10.])
    normal = np.array([0., 1.])
    y, x = np.indices((21, 21))
    samples = x[..., None] - 10 + np.linspace(-.5, .5, 128)
    edge = 10.2 + .12*samples**2
    area = np.clip(y[..., None]+.5-edge, 0, 1).mean(axis=-1)
    lab = np.repeat((40+100*area)[..., None], 3, axis=-1)
    settings = RefinementSettings(mode="pae")
    result, report = estimate_native(lab, np.ones((21, 21), bool), origin, normal, settings,
                                     lambda points: points, allow_curve=True)
    assert result is not None, report
    assert result.pixel[1] == pytest.approx(10.2, abs=.03)
    assert result.curvature_per_px == pytest.approx(.24, abs=.02)


def test_fusion_rejects_conflict_regardless_of_fitting_residual():
    first = Estimate("zernike", (10., 10.), (0., 1.), 40., 1.)
    second = replace(first, method="pae", pixel=(10., 10.9), residual=.001)
    selected, px, meters, reason = fuse(first, second, RefinementSettings(mode="adaptive"),
                                       lambda points: points * [.1, .4])
    assert selected is None and reason
    assert px == pytest.approx(.9)
    assert meters == pytest.approx(.36)


def test_adaptive_candidates_reuse_width_tracking_and_reject_obscured_locations(tmp_path):
    data, path = synthetic_data(tmp_path)
    geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    plans, _ = plan_windows(data, CRS)
    area = project_boundary(data, CRS)
    strip = unwrap(plans[0], source(path), CRS, geo, grid_cells(area, geo), retain_native=True)
    settings = RefinementSettings(mode="adaptive")
    rows = track(strip, refine_candidates=NativeCandidateRefiner(strip, settings))
    assert any(row["pair"] for row in rows)
    assert all(not (20 < strip.ground(row["column"], 0)[0]-X < 27) for row in rows if row["pair"])
    assert all(abs(row["pair"].width_error_m) <= .24 for row in rows if row["pair"])
