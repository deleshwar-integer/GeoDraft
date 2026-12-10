"""Test two-curb registration and prove the automatic rebuild preserves width."""
from pathlib import Path

import numpy as np
import pytest

rasterio = pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from pyproj import Transformer
from rasterio.transform import from_origin
from shapely import transform
from shapely.geometry import LineString, box, mapping, shape

from engine.boc.alignment import align_boc_geometry
from engine.boc.auto_shift import detect_road_shifts

X, Y = 500000, 4600000
CRS = "EPSG:32616"


def scene(tmp_path, center_shift, half_width):
    geo = Transformer.from_crs(CRS, 4326, always_xy=True).transform

    def item(geometry):
        return {"type": "Feature", "geometry": mapping(transform(geometry, geo, interleaved=False)),
                "properties": {"road": "Test Road"}}

    def collection(features):
        return {"type": "FeatureCollection", "features": features}

    line = LineString([(X-35, Y), (X+35, Y)])
    edges = [LineString([(X-35, Y+offset), (X+35, Y+offset)]) for offset in (-4, 4)]
    boundary = box(X-40, Y-15, X+40, Y+15)
    data = {"crs": CRS, "boundary": collection([item(boundary)]),
            "centerlines": collection([item(line)]), "edges": collection(list(map(item, edges)))}
    photo = Path(tmp_path) / "test.tif"
    rows, cols, gsd = 320, 840, .10
    y = 16 - (np.arange(rows) + .5) * gsd
    x = -42 + (np.arange(cols) + .5) * gsd
    inside = abs(y - center_shift) <= half_width
    # Simulate two curb boundaries and a high-contrast lane stripe inside the road.
    stripe = (abs(y-center_shift) < .08)[:, None] & ((x % 9) < 3)[None, :]
    image = np.where(inside[None, :, None], np.array([92, 96, 90])[:, None, None],
                     np.array([153, 172, 128])[:, None, None])
    image = np.repeat(image, cols, axis=2)
    image[:, stripe] = 210
    with rasterio.open(photo, "w", driver="GTiff", width=cols, height=rows, count=3,
                       dtype="uint8", crs=CRS, transform=from_origin(X-42, Y+16, gsd, gsd),
                       photometric="RGB") as file:
        file.write(image.astype(np.uint8))
    return data, photo


@pytest.mark.parametrize(("shift", "width", "status"), [
    (1.35, 4.0, "shifted"), (0.0, 4.0, "retained"), (1.35, 5.4, "uncertain"),
])
def test_road_shift_uses_both_visible_curbs(tmp_path, shift, width, status):
    data, image = scene(tmp_path, shift, width)
    report = detect_road_shifts(data, image)
    result = report["roads"]["Test Road"]
    assert result["status"] == status, result
    if status == "shifted":
        assert result["shift_xy_m"] == pytest.approx([0, shift], abs=.12)
        assert result["stations_consistent"] >= 4


def test_automatic_placement_translates_width_dimension_without_changing_measurement(tmp_path):
    data, image = scene(tmp_path, 1.35, 4)
    result = detect_road_shifts(data, image)["roads"]["Test Road"]
    edges = data["edges"]["features"]
    for edge in edges:
        edge["properties"]["feature"] = "BOC"
    axes = [{"road": "Test Road", "geometry": shape(data["centerlines"]["features"][0]["geometry"])}]
    geo = Transformer.from_crs(CRS, 4326, always_xy=True).transform
    grid = Transformer.from_crs(4326, CRS, always_xy=True).transform
    dimension = {"road": "Test Road", "edge_type": "BOC", "width": 8.0, "width_m": 8.0,
                 "input_unit": "m", "geometry": LineString([geo(X, Y-4), geo(X, Y+4)])}
    report = align_boc_geometry(edges, axes, [dimension], [], CRS, None,
                                shifts={"Test Road": result["shift_xy_m"]})
    assert report["Test Road"]["preserves_widths"]
    assert dimension["width"] == dimension["width_m"] == 8
    line = transform(dimension["geometry"], grid, interleaved=False)
    assert line.length == pytest.approx(8, abs=1e-7)
    assert line.centroid.y-Y == pytest.approx(1.35, abs=.12)
