import numpy as np
from pyproj import Transformer
import pytest

rasterio = pytest.importorskip("rasterio")
from rasterio.transform import from_origin
from shapely.geometry import LineString

from engine.road_detail.detect import edge_samples, evidence_segments, image_gradients
from engine.road_detail.imagery import affine_xy, read_area


def test_curved_edge_with_known_pixel_coordinates(tmp_path):
    crs = 32617
    affine = from_origin(500000, 3900000, 0.2, 0.2)
    columns, rows = np.meshgrid(np.arange(180), np.arange(100))
    curve = 43 + 0.0009 * (columns - 90) ** 2
    grayscale = np.where(rows + 0.5 < curve, 72, 165).astype(np.uint8)
    rgb = np.stack([grayscale] * 3)
    path = tmp_path / "source.tif"
    with rasterio.open(path, "w", driver="GTiff", width=180, height=100, count=3,
                       dtype="uint8", crs=crs, transform=affine) as raster:
        raster.write(rgb)
    geographic = Transformer.from_crs(crs, 4326, always_xy=True)
    west, north = geographic.transform(*affine_xy(affine, 8, 6))
    east, south = geographic.transform(*affine_xy(affine, 172, 94))
    image, valid, image_affine, image_crs, pixel_m = read_area(
        path, (west, south, east, north), crs,
    )
    assert pixel_m == pytest.approx([0.2, 0.2], abs=1e-8)
    baseline = LineString([affine_xy(affine, 25, 40), affine_xy(affine, 155, 40)])
    expected = LineString([affine_xy(affine, col, 43 + 0.0009 * (col - 90.5) ** 2)
                           for col in range(25, 156)])
    transform = Transformer.from_crs(crs, image_crs, always_xy=True)
    samples = edge_samples(baseline, image_gradients(image, valid), transform, ~image_affine, pixel_m, 2)
    segments = list(evidence_segments(samples))
    assert len(segments) == 1
    candidate, metadata = segments[0]
    assert candidate.hausdorff_distance(expected) < 0.21
    assert candidate.hausdorff_distance(expected) < baseline.hausdorff_distance(expected) / 3
    assert metadata["status"] == "requires_review"


def test_flat_raster_and_nodata_emit_no_candidates():
    rgb = np.full((3, 80, 90), 100, dtype=np.uint8)
    affine = from_origin(500000, 3900000, 0.2, 0.2)
    transform = Transformer.from_crs(32617, 32617, always_xy=True)
    baseline = LineString([affine_xy(affine, 15, 40), affine_xy(affine, 75, 40)])
    valid = np.ones(rgb.shape[1:], dtype=bool)

    def detect():
        return list(evidence_segments(edge_samples(
            baseline, image_gradients(rgb, valid), transform, ~affine, [0.2, 0.2], 2,
        )))

    assert detect() == []
    rgb[:, 40:] = 10
    valid[28:52] = False
    assert detect() == []


def test_unreferenced_tiff_rejected(tmp_path):
    path = tmp_path / "unreferenced.tif"
    with rasterio.open(path, "w", driver="GTiff", width=8, height=8, count=1,
                       dtype="uint8", transform=from_origin(0, 8, 1, 1)) as raster:
        raster.write(np.ones((8, 8), dtype=np.uint8), 1)
    with pytest.raises(ValueError, match="defined CRS"):
        read_area(path, (-81, 35, -80, 36), 32617)

def test_catalog_search_uses_the_current_da(monkeypatch):
    from types import SimpleNamespace
    from engine.road_detail.imagery import discover_services

    generator = np.random.default_rng(73)
    queried = []

    def search(url, *, params, timeout):
        west, south, east, north = map(float, params["bbox"].split(","))
        queried.append((west, south, east, north))
        item = {
            "title": "Orthophoto",
            "url": "https://imagery.example.gov/arcgis/rest/services/current/ImageServer",
            "extent": [[west - .01, south - .01], [east + .01, north + .01]],
        }
        return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"results": [item]})

    monkeypatch.setattr("engine.road_detail.imagery.requests.get", search)
    for _ in range(2):
        lon, lat = map(float, generator.uniform(-60, 60, 2))
        bounds = (lon, lat, lon + .01, lat + .01)
        assert len(discover_services(bounds)) == 1
        assert queried[-1] == bounds
    assert queried[0] != queried[1]

def test_hd_aerial_review_runs_without_segmentation(tmp_path, monkeypatch):
    import json
    from types import SimpleNamespace
    import geopandas as gpd
    from shapely.geometry import box

    from engine.visualization.preview import render_saved_preview
    from engine.road_detail import __main__ as detail

    phase_one = tmp_path / "phase-one"
    phase_one.mkdir()
    destination = tmp_path / "aerial"
    destination.mkdir()
    x, y = 500000, 3900000
    boundary = gpd.GeoDataFrame(geometry=[box(x+5, y+5, x+25, y+25)], crs=32617).to_crs(4326)
    boundary.to_file(phase_one / "boundary.geojson", driver="GeoJSON")
    empty = '{"type":"FeatureCollection","features":[]}'
    for name in ("roads.geojson", "buildings.geojson"):
        (phase_one / name).write_text(empty, encoding="utf-8")
    imagery = tmp_path / "orthophoto.tif"
    affine = from_origin(x, y+30, .2, .2)
    image = np.full((3, 150, 150), 40, dtype=np.uint8)
    image[0, 45:105] = 155
    with rasterio.open(imagery, "w", driver="GTiff", width=150, height=150, count=3,
                       dtype="uint8", crs=32617, transform=affine) as raster:
        raster.write(image)
    def unexpected(*args):
        pytest.fail("Visual review must never invoke the segmentation model.")
    monkeypatch.setattr(detail, "load_predictor", unexpected)
    args = SimpleNamespace(run=phase_one, extent=None, search_m=2, imagery_file=imagery,
                           imagery_date=None, imagery_only=True)
    detail.run(args, destination)
    metadata = json.loads((destination / "imagery_metadata.json").read_text())
    assert metadata["sampling_grid_m_per_pixel"] == pytest.approx([.2, .2])
    raster = destination / "review_imagery.tif"
    view = render_saved_preview(phase_one, (), hd_imagery=(raster, metadata))
    assert "Satellite" in view and "Street map" in view
    assert "Drawing overlays" in view and "data:image/png;base64," in view
    assert not (destination / "road_refinement_report.json").is_file()


def test_hd_rejects_black_and_monochrome_rasters():
    from engine.road_detail.imagery import validate_pixels

    valid = np.ones((60, 80), dtype=bool)
    pixels = np.zeros((3, 60, 80), dtype=np.uint8)
    with pytest.raises(ValueError, match="mostly black"):
        validate_pixels(pixels, valid, color_required=True)
    pixels[:] = 100
    with pytest.raises(ValueError, match="natural-color"):
        validate_pixels(pixels, valid, color_required=True)
    pixels[1, 20:40, 20:40] = 150
    validate_pixels(pixels, valid, color_required=True)


def test_catalog_prefers_current_natural_color_imagery(monkeypatch):
    from types import SimpleNamespace
    from engine.road_detail.imagery import discover_services

    root = "https://imagery.example.gov/arcgis/rest/services/"
    extent = [[-10, -10], [10, 10]]
    items = [
        {"title": title, "url": root + name + "/ImageServer", "extent": extent}
        for title, name in (
            ("Orthoimagery (1998)", "historic"),
            ("Orthophotography 2024 CIR", "infrared"),
            ("Orthophotography_2023", "recent"),
            ("Latest Orthoimagery", "current"),
        )
    ]
    monkeypatch.setattr("engine.road_detail.imagery.requests.get", lambda *args, **kwargs:
                        SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"results": items}))
    assert discover_services((-1, -1, 1, 1)) == [
        root + name + "/ImageServer" for name in ("current", "recent", "historic")
    ]
