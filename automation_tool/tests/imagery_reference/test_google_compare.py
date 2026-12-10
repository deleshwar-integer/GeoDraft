"""Google Satellite capture and its pixel comparison with the NAIP window."""
from threading import Thread

import numpy as np
import pytest
import requests

cv2 = pytest.importorskip("cv2")
pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from affine import Affine

from app import config, server
from engine.imagery_reference import google_compare as gc
from engine.imagery_reference.automatic import Comparison
from engine.imagery_reference.experiment import footprint_preview, preview_grid
from engine.imagery_reference.native import NativePatch

BOUNDS = (-87.90420, 42.42920, -87.90395, 42.42975)      # about 20 m by 60 m of road corridor
SCALE20 = gc.TILE * 2**20 / (2*gc.EARTH)


def png(rgb):
    return cv2.imencode(".png", rgb[..., ::-1])[1].tobytes()


def world(gx, gy):
    """A blocky synthetic scene in zoom-20 mosaic pixel coordinates, as RGB."""
    cx, cy = np.meshgrid(np.floor(gx/40).astype(np.int64), np.floor(gy/40).astype(np.int64))
    h = (cx*73856093 ^ cy*19349663) % 251
    return np.stack([60 + h*.6, 90 + ((h*7) % 120)*.8, 70 + ((h*13) % 100)], axis=-1).astype(np.uint8)


class FakeSatellite:
    endpoint = "/api/google-satellite/test"

    def __init__(self, failure=None, missing=()):
        self.calls = []
        self.failure = failure
        self.missing = missing

    def tile(self, zoom, x, y):
        self.calls.append((zoom, x, y))
        if zoom in self.missing:
            response = requests.Response()
            response.status_code = 404
            raise requests.HTTPError(response=response)
        if self.failure:
            raise self.failure
        origin = np.arange(gc.TILE) + .5
        return png(world(x*gc.TILE + origin, y*gc.TILE + origin)), "image/png"

    def viewport(self, query):
        assert float(query["north"][0]) > float(query["south"][0])
        return {"copyright": "Imagery 2026 Test Provider"}


def naip_patch():
    """The same scene sampled at about 0.6 m/px, as the NAIP window would deliver it."""
    grid = preview_grid(BOUNDS)
    pixel = .8                                           # Web Mercator metres, about 0.59 m on the ground
    width, height = int((grid.east-grid.west)/pixel) + 4, int((grid.north-grid.south)/pixel) + 4
    west, north = grid.west - 2*pixel, grid.north + 2*pixel
    x = west + (np.arange(width) + .5)*pixel
    y = north - (np.arange(height) + .5)*pixel
    rgb = world((x+gc.EARTH)*SCALE20, (gc.EARTH-y)*SCALE20)
    metadata = {"permissions": {"visualization": True}, "geographic_bounds": BOUNDS,
                "source": "USGS National Map / USDA NAIP", "acquisition_date": "2021-07-01"}
    return NativePatch("window-1", rgb, np.ones((height, width), bool), Affine(pixel, 0, west, 0, -pixel, north),
                       "EPSG:3857", .59, metadata)


def test_stitched_google_tiles_sit_exactly_on_the_shared_grid():
    grid = preview_grid(BOUNDS, 200)
    requested = []

    def fetch(zoom, x, y):
        requested.append((zoom, x, y))
        origin = np.arange(gc.TILE) + .5
        gx, gy = x*gc.TILE + origin, y*gc.TILE + origin
        wave = np.stack([127 + 100*np.sin(2*np.pi*gx[None, :]/131 + 0*gy[:, None]),
                         127 + 100*np.sin(2*np.pi*gy[:, None]/113 + 0*gx[None, :]),
                         np.full((gc.TILE, gc.TILE), 100.)], axis=-1)
        return png(np.round(wave).astype(np.uint8))

    rgb, info = gc.stitch(fetch, grid, 18)
    x, y = grid.centers()
    scale = gc.TILE * 2**18 / (2*gc.EARTH)
    expected_red = 127 + 100*np.sin(2*np.pi*((x+gc.EARTH)*scale)/131)
    expected_green = 127 + 100*np.sin(2*np.pi*((gc.EARTH-y)*scale)/113)
    assert rgb.shape == (grid.rows, grid.columns, 3)
    assert np.abs(rgb[..., 0].astype(float) - expected_red[None, :]).max() <= 2
    assert np.abs(rgb[..., 1].astype(float) - expected_green[:, None]).max() <= 2
    assert info["zoom"] == 18 and info["tiles"] == len(requested)
    assert len(set(requested)) == len(requested) <= gc.MAX_TILES


def test_capture_falls_back_to_a_coarser_zoom_and_keeps_the_attribution():
    satellite = FakeSatellite(missing=(20,))
    rgb, info = gc.capture(satellite, preview_grid(BOUNDS, 200), BOUNDS)
    assert info["zoom"] == 19 and info["copyright"] == "Imagery 2026 Test Provider"
    assert {zoom for zoom, _, _ in satellite.calls} == {20, 19}

    response = requests.Response()
    response.status_code = 403
    with pytest.raises(gc.GoogleCaptureError, match="HTTP 403"):
        gc.capture(FakeSatellite(failure=requests.HTTPError(response=response)), preview_grid(BOUNDS, 200), BOUNDS)
    with pytest.raises(gc.GoogleCaptureError, match="unavailable"):
        gc.capture(FakeSatellite(failure=requests.ConnectionError()), preview_grid(BOUNDS, 200), BOUNDS)
    with pytest.raises(gc.GoogleCaptureError, match="no satellite imagery"):
        gc.capture(FakeSatellite(missing=(20, 19, 18)), preview_grid(BOUNDS, 200), BOUNDS)


def scene(seed, rows=620, columns=230):
    rng = np.random.default_rng(seed)
    image = np.zeros((rows, columns, 3), np.float32)
    image[:] = (70, 130, 60)
    image = cv2.GaussianBlur(image + rng.normal(0, 9, (rows, columns, 1)).astype(np.float32), (0, 0), 1.2)
    image[:, 80:150] = (95, 98, 100)
    image[:, 112:116][(np.arange(rows) % 40) < 22] = (230, 230, 225)
    for _ in range(14):
        y, x = rng.integers(10, rows-60), rng.choice([rng.integers(5, 55), rng.integers(165, 200)])
        image[y:y+rng.integers(20, 55), x:x+rng.integers(18, 30)] = rng.uniform(120, 210, 3)
    for _ in range(25):
        y, x = rng.integers(10, rows-10), rng.choice([rng.integers(5, 75), rng.integers(155, 225)])
        cv2.circle(image, (int(x), int(y)), int(rng.integers(5, 10)),
                   tuple(float(value) for value in rng.uniform(20, 60, 3)), -1)
    return np.clip(image, 0, 255).astype(np.uint8)


def shifted(image, dx, dy):
    return cv2.warpAffine(image, np.float32([[1, 0, dx], [0, 1, dy]]), image.shape[1::-1],
                          flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)


def coarse(image):
    small = cv2.resize(image, (image.shape[1]//6, image.shape[0]//6), interpolation=cv2.INTER_AREA)
    return cv2.resize(small, image.shape[1::-1], interpolation=cv2.INTER_LINEAR)


@pytest.mark.parametrize("dx, dy", [(0, 0), (5, 0), (-5, 0), (0, 8), (0, -8), (10, 6)])
def test_pixel_comparison_recovers_the_google_minus_naip_offset(dx, dy):
    base = scene(1)
    valid = np.ones(base.shape[:2], bool)
    metrics, overlay = gc.compare_pixels(coarse(base), valid, shifted(base, dx, dy), (23.0, 62.0), .6)
    # Google features moved east (+dx columns) or south (+dy rows); each grid pixel is 0.1 m.
    assert metrics["offset_m"]["east"] == pytest.approx(dx*.1, abs=.15)
    assert metrics["offset_m"]["north"] == pytest.approx(-dy*.1, abs=.15)
    assert metrics["verdict"] == ("aligned" if not (dx or dy) else "offset")
    agreement = metrics["edge_agreement"]
    assert agreement["after_offset_removed"]["f1"] >= agreement["as_captured"]["f1"] - .02
    assert overlay.shape == base.shape


def test_pixel_comparison_does_not_invent_an_offset_for_unrelated_images():
    valid = np.ones((620, 230), bool)
    for seed in (11, 12, 13):
        metrics, _ = gc.compare_pixels(coarse(scene(seed)), valid, scene(seed + 100), (23.0, 62.0), .6)
        assert metrics["verdict"] == "inconclusive"
        assert metrics["message"]
    noise = np.random.default_rng(0).integers(0, 255, (620, 230, 3), dtype=np.uint8)
    assert gc.compare_pixels(noise, valid, scene(1), (23.0, 62.0), .6)[0]["verdict"] == "inconclusive"


def test_pixel_comparison_needs_shared_valid_imagery():
    valid = np.zeros((620, 230), bool)
    valid[:5] = True
    metrics, overlay = gc.compare_pixels(coarse(scene(1)), valid, scene(1), (23.0, 62.0), .6)
    assert metrics["verdict"] == "inconclusive" and overlay is None


@pytest.fixture
def stage2_server(tmp_path, monkeypatch):
    run = "d" * 32
    (tmp_path / run).mkdir()
    (tmp_path / run / "da_drafting.dxf").write_bytes(b"stage-one")
    monkeypatch.setattr(config, "RUNS", tmp_path)
    monkeypatch.setattr(config, "REFERENCE_RUNS", tmp_path / "references")
    with server.Server(("127.0.0.1", 0)) as app:
        listener = Thread(target=app.serve_forever, daemon=True)
        listener.start()
        app.google_satellite = FakeSatellite()
        comparison = Comparison(app, tmp_path, tmp_path / "references", run)
        comparison.patches.add(naip_patch())
        app.stage_comparisons[run] = comparison
        base = f"http://127.0.0.1:{app.server_port}/api/runs/{run}/stage-2-comparison/{comparison.id}"
        try:
            yield app, comparison, base
        finally:
            app.shutdown()
            listener.join(timeout=5)


CONFIRM = {"X-Imagery-Permission": "analyze"}


def test_google_capture_is_refused_until_the_engineer_confirms_analysis_rights(stage2_server):
    app, _, base = stage2_server
    refused = requests.get(base + "/google-compare.json?window=window-1", timeout=10)
    assert refused.status_code == 403
    assert app.google_satellite.calls == []
    app.google_satellite.endpoint = None
    unavailable = requests.get(base + "/google-compare.json?window=window-1", headers=CONFIRM, timeout=10)
    assert unavailable.status_code == 503


def test_google_comparison_shares_the_naip_grid_and_is_cached_in_memory(stage2_server):
    app, comparison, base = stage2_server
    url = base + "/google-compare.json?window=window-1"
    response = requests.get(url, headers=CONFIRM, timeout=60)
    assert response.status_code == 200
    result = response.json()
    google = cv2.imdecode(np.frombuffer(
        __import__("base64").b64decode(result["google"]["image"].split(",", 1)[1]), np.uint8), cv2.IMREAD_COLOR)
    footprint = cv2.imdecode(np.frombuffer(footprint_preview(naip_patch()), np.uint8), cv2.IMREAD_UNCHANGED)
    assert google.shape[:2] == footprint.shape[:2]
    assert result["google"]["zoom"] == 20 and result["google"]["copyright"].endswith("Test Provider")
    assert result["naip"]["source"].startswith("USGS National Map")
    assert result["comparison"]["verdict"] in {"aligned", "offset"}
    assert result["comparison"]["offset_m"]["magnitude"] < .6
    assert result["edge_overlay"].startswith("data:image/png;base64,")
    assert "never feed BOC detection" in result["note"]

    fetched = len(app.google_satellite.calls)
    assert requests.get(url, headers=CONFIRM, timeout=60).content == response.content
    assert len(app.google_satellite.calls) == fetched
    assert list(comparison.google_views) == ["window-1"]


def test_google_comparison_reports_missing_windows_and_upstream_failures(stage2_server):
    app, comparison, base = stage2_server
    assert requests.get(base + "/google-compare.json?window=nope", headers=CONFIRM, timeout=10).status_code == 404
    stale = base[:-32] + "0"*32 + "/google-compare.json?window=window-1"
    assert requests.get(stale, headers=CONFIRM, timeout=10).status_code == 404
    response = requests.Response()
    response.status_code = 403
    app.google_satellite = FakeSatellite(failure=requests.HTTPError(response=response))
    failed = requests.get(base + "/google-compare.json?window=window-1", headers=CONFIRM, timeout=30)
    assert failed.status_code == 502 and "HTTP 403" in failed.json()["error"]
    assert not comparison.google_views
