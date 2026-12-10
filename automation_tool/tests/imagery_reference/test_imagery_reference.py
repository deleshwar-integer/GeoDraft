"""Native strip, two-curb tracking, and exact-width CAD rebuild regressions."""
from pathlib import Path

import numpy as np
import pytest

rasterio = pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from pyproj import Transformer
from rasterio.transform import from_origin
from shapely import transform
from shapely.geometry import LineString, Point, box, mapping, shape

from engine.imagery_reference.optimizer import corrections, reference_layers
from engine.imagery_reference.raster import RasterSource, grid_cells
from engine.imagery_reference.rebuild import rebuild_reference
from engine.imagery_reference.strips import plan_windows, project_boundary, unwrap
from engine.imagery_reference.tracking import track

X, Y = 500000, 4600000
CRS = "EPSG:32616"
GSD = .12


def synthetic_data(tmp_path, gsd=GSD, mismatch=0, obscured=True):
    geo = Transformer.from_crs(CRS, 4326, always_xy=True).transform

    def item(geometry):
        return {"type": "Feature", "geometry": mapping(transform(geometry, geo, interleaved=False)),
                "properties": {"road": "Fixture Road"}}

    def collection(features):
        return {"type": "FeatureCollection", "features": features}

    line = LineString([(X-45, Y), (X+45, Y)])
    edges = [LineString([(X-45, Y+offset), (X+45, Y+offset)]) for offset in (-4, 4)]
    boundary = box(X-48, Y-15, X+48, Y+15)
    data = {"crs": CRS, "boundary": collection([item(boundary)]),
            "centerlines": collection([item(line)]), "edges": collection(list(map(item, edges)))}
    path = Path(tmp_path) / f"fixture-{gsd}-{mismatch}.tif"
    height, width = int(np.ceil(32/gsd)), int(np.ceil(100/gsd))
    x = -50+(np.arange(width)+.5)*gsd
    y = 16-(np.arange(height)+.5)*gsd
    offset = truth(x)
    pavement = abs(y[:, None]-offset[None, :]) < 4+mismatch
    rgb = np.where(pavement[None], np.array([79, 86, 84])[:, None, None],
                   np.array([143, 173, 124])[:, None, None]).astype("uint8")
    marking = (abs(y[:, None]-offset[None, :]) < .12) & ((x % 9) < 5)[None, :]
    rgb[:, marking] = 222
    if obscured:
        rgb[:, :, (x > 20) & (x < 27)] = np.array([107, 110, 98])[:, None, None]
    with rasterio.open(path, "w", driver="GTiff", width=width, height=height, count=3,
                       dtype="uint8", crs=CRS, transform=from_origin(X-50, Y+16, gsd, gsd),
                       photometric="RGB") as raster:
        raster.write(rgb)
        raster.update_tags(ACQUISITION_DATE="2025-04-10")
    return data, path


def truth(x):
    return np.maximum(0, 1.25*(1-np.abs(x+4)/25))


def source(path):
    return RasterSource(path, {"kind": "county", "label": "Controlled test source",
                               "permissions": {"acquisition": True, "visualization": True,
                                               "processing": True, "derivatives": True,
                                               "persistent_cache": False}})


def dataset_strip(data, path):
    to_geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    area = project_boundary(data, CRS)
    plans, excluded = plan_windows(data, CRS)
    assert not excluded
    return unwrap(plans[0], source(path), CRS, to_geo, grid_cells(area, to_geo)), to_geo


def test_native_strip_and_coordinate_mapping(tmp_path):
    data, path = synthetic_data(tmp_path)
    strip, _ = dataset_strip(data, path)
    assert strip.metadata["acquisition_date"] == "2025-04-10"
    assert strip.gsd == pytest.approx(GSD, abs=1e-7)
    assert strip.metadata["grid_ids"]
    column = np.abs(strip.stations - 45).argmin()
    assert strip.ground(column, 4) == pytest.approx([X-45+strip.stations[column], Y+4], abs=1e-6)


def test_tracking_local_shift_and_no_unobserved_gap_correction(tmp_path):
    data, path = synthetic_data(tmp_path)
    strip, to_geo = dataset_strip(data, path)
    rows = track(strip)
    report = corrections(strip, rows, to_geo)
    assert report["proposals"], report
    assert report["observed_length_m"] < report["eligible_length_m"]
    assert max(p["maximum_width_error_m"] for p in report["proposals"]) < .001
    assert all(not (20 < strip.ground(row["column"], 0)[0]-X < 27)
               for row in rows if row["pair"])
    assert any(item["properties"]["kind"] == "reference_midpoint"
               for item in reference_layers(strip, rows, to_geo)["features"])


def test_width_conflict_stays_unproposed(tmp_path):
    data, path = synthetic_data(tmp_path, mismatch=1.5, obscured=False)
    strip, to_geo = dataset_strip(data, path)
    rows = track(strip)
    assert not corrections(strip, rows, to_geo)["proposals"]


def test_apply_keeps_row_origins_and_drawing_width(tmp_path):
    data, path = synthetic_data(tmp_path)
    strip, to_geo = dataset_strip(data, path)
    report = corrections(strip, track(strip), to_geo)
    edges = data["edges"]["features"]
    center = data["centerlines"]["features"][0]
    for edge in edges:
        edge["properties"].update(feature="BOC", corridor_id="0:1")
    untouched = {"geometry": edges[0]["geometry"], "properties": {"feature": "ROW", "road": "Fixture Road"}}
    edges.append(untouched)
    baseline_row = untouched["geometry"]
    axes = [{"geometry": shape(center["geometry"]), "road": "Fixture Road", "corridor_id": "0:1"}]
    geo = to_geo.transform
    to_grid = Transformer.from_crs(4326, CRS, always_xy=True).transform
    dims = [{"edge_type": "BOC", "width_m": 8, "width": 8, "road": "Fixture Road",
             "geometry": LineString([geo(X-3, Y-4), geo(X-3, Y+4)])}]
    result = rebuild_reference(edges, axes, dims, [], CRS, report["proposals"])
    assert result["Fixture Road"]["preserves_widths"]
    assert untouched["geometry"] == baseline_row
    moved = transform(dims[0]["geometry"], to_grid, interleaved=False)
    assert moved.length == pytest.approx(8, abs=1e-7)
    assert moved.centroid.y > Y+.5
    end = transform(axes[0]["geometry"], to_grid, interleaved=False)
    assert end.coords[0] == pytest.approx((X-45, Y), abs=1e-7)
    assert end.distance(Point(X, Y+truth(0))) < .4


def test_stitched_fit_crosses_overlap_without_adding_an_artificial_anchor(tmp_path, monkeypatch):
    from engine.imagery_reference import strips
    from engine.imagery_reference.optimizer import stitched_outcomes

    monkeypatch.setattr(strips, "CORE_M", 45)
    data, path = synthetic_data(tmp_path)
    geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    plans, _ = plan_windows(data, CRS)
    assert len(plans) == 2
    cells = grid_cells(project_boundary(data, CRS), geo)
    images = [unwrap(plan, source(path), CRS, geo, cells) for plan in plans]
    reference = stitched_outcomes(((strip, track(strip)) for strip in images), geo)
    proposals = [item for row in reference for item in row["proposals"]]
    combined = next(item for item in proposals if len(item["window_ids"]) == 2)
    around_seam = min(combined["stations"], key=lambda item: abs(item["station_m"]-45))
    assert around_seam["lateral_displacement_m"] > .6


def test_registration_check_requires_correct_independent_control(tmp_path):
    _, path = synthetic_data(tmp_path)
    configured = source(path)
    geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    with rasterio.open(path) as imagery:
        x, y = imagery.xy(20, 20)
    configured.supplied["ground_controls"] = [{"pixel_col_row": [20, 20], "lon_lat": geo.transform(x, y)}]
    assert configured.describe(CRS)["control_rmse_m"] < .001
    configured.supplied["ground_controls"][0]["lon_lat"] = geo.transform(x+1, y)
    with pytest.raises(ValueError, match="registration tolerance"):
        configured.describe(CRS)


def test_native_condition_routing_preserves_automatic_comparison_proposals(tmp_path):
    import json

    from engine.imagery_reference.adaptive import RefinementSettings
    from engine.imagery_reference.automatic import scan

    data, imagery = synthetic_data(tmp_path)
    reader = source(imagery)
    geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    boundary = project_boundary(data, CRS)
    settings = RefinementSettings(mode="quadratic")
    args = data, reader, CRS, geo, boundary, lambda *args, **kwargs: None
    options = {"native_result": lambda *args: None, "settings": settings}
    raw, _, _ = scan(*args, **options)
    network = {}
    routed, _, _ = scan(*args, **options, network=network)
    assert [row["proposals"] for row in raw] == [row["proposals"] for row in routed]
    assert {"registration", "road_gap_assessments", "junction_trials"} <= network.keys()
    diagnostic = routed[0]["diagnostics"]
    assert "candidate_analysis" in diagnostic and "boundary" in diagnostic["likelihood_maps"]
    json.dumps({"windows": routed, "network": network}, allow_nan=False)


def test_native_comparison_with_no_correction_still_publishes_curb_evidence(tmp_path, monkeypatch):
    import json
    from types import SimpleNamespace

    from engine.imagery_reference import automatic
    from engine.imagery_reference.adaptive import RefinementSettings

    data, imagery = synthetic_data(tmp_path, mismatch=1.5, obscured=False)
    reader = source(imagery)
    monkeypatch.setattr(automatic, "read_run", lambda folder: data)
    monkeypatch.setattr(automatic, "configured_sources", list)
    monkeypatch.setattr(automatic, "RasterStack",
                        lambda *args: SimpleNamespace(info=reader.describe(CRS), read=reader.read))
    result = automatic.Comparison(None, tmp_path, tmp_path / "imagery", "fixture",
                                  "native_subpixel", RefinementSettings(mode="quadratic"))
    result.execute()
    snapshot = result.snapshot()
    assert snapshot["status"] == "success"
    assert snapshot["changed"] is False
    assert snapshot["diagnostic_warnings"] == []
    reference = json.loads((result.directory / "reference.geojson").read_bytes())
    stations = json.loads((result.directory / "stations.json").read_bytes())
    assert reference["features"] and stations["windows"][0]["stations"]
    assert not (result.directory / "comparison.geojson").exists()


def test_stage2_footprint_is_north_up_and_respects_display_permission():
    import cv2
    from affine import Affine

    from engine.imagery_reference.experiment import footprint_preview
    from engine.imagery_reference.native import NativePatch

    lonlat = Transformer.from_crs(3857, 4326, always_xy=True)
    metadata = {"permissions": {"visualization": True},
                "geographic_bounds": lonlat.transform_bounds(10, 20, 30, 30)}
    rgb = np.zeros((10, 20, 3), dtype=np.uint8)
    rgb[:5, :, 0] = 230
    rgb[5:, :, 2] = 190
    valid = np.ones((10, 20), dtype=bool)
    valid[:, 16:] = False
    patch = NativePatch("test", rgb, valid, Affine(1, 0, 10, 0, -1, 30), "EPSG:3857", 1, metadata)
    preview = cv2.imdecode(np.frombuffer(footprint_preview(patch, max_dimension=20), np.uint8),
                           cv2.IMREAD_UNCHANGED)
    assert preview.shape == (10, 20, 4)
    assert tuple(preview[1, 2]) == (0, 0, 230, 255)
    assert tuple(preview[8, 2]) == (190, 0, 0, 255)
    assert preview[3, 19, 3] == 0
    metadata["permissions"]["visualization"] = False
    assert footprint_preview(patch) is None
