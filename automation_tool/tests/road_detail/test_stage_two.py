"""Regression checks for the separate Stage 2 outputs and native imagery."""
import hashlib
import json

import numpy as np
from pyproj import Transformer
import pytest
import rasterio
from rasterio.transform import from_origin
from shapely.geometry import box, mapping
from shapely import transform

from engine.road_detail import stage_two
from engine.road_detail.providers import _mosaic, _write


def _raster(path, west, north, values, valid=None, *, size=0.2, crs="EPSG:32643"):
    with rasterio.open(
        path, "w", driver="GTiff", width=values.shape[1], height=values.shape[0],
        count=3, dtype="uint8", crs=crs, transform=from_origin(west, north, size, size),
    ) as target:
        target.write(np.stack([values] * 3))
        if valid is not None:
            target.write_mask(valid)
    return path


def test_native_mosaic_preserves_zero_pixels_and_source_grid(tmp_path):
    first_values = np.full((4, 4), 31, dtype="uint8")
    first_values[:, 3] = 0
    second_values = np.full((4, 4), 70, dtype="uint8")
    mask = np.full((4, 4), 255, dtype="uint8")
    mask[0, 0] = 0
    left = _raster(tmp_path / "left.tif", 500000, 3200000, first_values, mask, size=1)
    right = _raster(tmp_path / "right.tif", 500003, 3200000, second_values, size=1)
    footprint = box(500000, 3199996, 500007, 3200000)
    result = tmp_path / "mosaic.tif"
    with rasterio.open(left) as a, rasterio.open(right) as b:
        image, affine = _mosaic([a, b], footprint)
        assert affine == a.transform
        _write(result, image, affine, a)
    with rasterio.open(result) as raster:
        assert raster.width == 7
        assert raster.res == (1, 1)
        assert raster.read(1)[1].tolist() == [31, 31, 31, 0, 70, 70, 70]
        assert raster.dataset_mask()[1, 3] == 255
        assert raster.dataset_mask()[0, 0] == 0


@pytest.mark.parametrize("analysis_allowed", [False, True])
def test_stage_two_import_keeps_baseline_immutable(tmp_path, monkeypatch, analysis_allowed):
    baseline = tmp_path / "stage_one"
    baseline.mkdir()
    output = tmp_path / "stage_two"
    output.mkdir()
    west, north = Transformer.from_crs(4326, 32643, always_xy=True).transform(77.215, 28.632)
    zone = box(west + 2, north - 11, west + 11, north - 2)
    boundary = transform(zone, Transformer.from_crs(32643, 4326, always_xy=True).transform, interleaved=False)
    (baseline / "boundary.geojson").write_text(json.dumps(mapping(boundary)), encoding="utf-8")
    (baseline / "da_drafting.dxf").write_bytes(b"stage one drawing")
    values = np.full((80, 80), 65, dtype="uint8")
    imported = _raster(tmp_path / "valid.tif", west, north, values)

    def snapshot():
        return {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in baseline.iterdir()}

    assert baseline not in output.parents
    before = snapshot()
    calls = []
    monkeypatch.setattr(stage_two, "_review_roads", lambda *args: calls.append(args) or 1)
    stage_two.run_stage_two(baseline, output, imported, allow_import_analysis=analysis_allowed)
    report = json.loads((output / "stage2_report.json").read_text(encoding="utf-8"))
    assert report["stage1_run"] == baseline.name
    assert report["providers"][0]["status"] == "no_coverage"
    assert report["datasets"][0]["native_gsd_m"] is None
    assert report["datasets"][0]["pixel_spacing_m"] == pytest.approx([0.2, 0.2])
    assert report["datasets"][0]["coverage_fraction"] == 1
    assert report["road_review"]["status"] == ("ready" if analysis_allowed else "skipped")
    assert len(calls) == int(analysis_allowed)
    assert (output / "comparison.html").is_file()
    assert snapshot() == before
