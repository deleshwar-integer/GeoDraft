import json
from types import SimpleNamespace

import geopandas as gpd
import pytest
import requests
from shapely.geometry import LineString, box

from engine.engineering.layers import LAYERS, build_engineering
from engine.common.exporter import export_geojson
from engine.engineering.fiber_alignment import propose_alignment, proposed_crossings
from engine.sources.overture import collect_supplemental, reconcile
from engine.sources.osm_fetcher import _overpass_call, _check_overpass_response
from engine.roads.geometry import build_road
from engine.roads.junction import junctions
from engine.roads.measurement import measure_road
from engine.roads.width import RoadWidthEstimator, resolve_width

CRS = 32643
MASK = box(-10, -20, 100, 40)


def test_twenty_foot_dimensions_and_crs():
    line = LineString([(0, 0), (100, 0)])
    width = resolve_width({"width": "9 m"}, manual="20 ft")
    assert width.width_m == pytest.approx(6.096)
    road = build_road(line, width.width_m, MASK, CRS)
    assert road.surface.is_valid
    assert road.surface.area == pytest.approx(609.6)
    assert road.left.bounds[1] == pytest.approx(3.048)
    assert road.right.bounds[1] == pytest.approx(-3.048)
    assert measure_road(road, width.width_m, MASK)["width"]["ft"] == 20
    with pytest.raises(ValueError, match="projected metre"):
        build_road(line, width.width_m, MASK, 4326)


def test_width_estimates_and_failures():
    estimator = RoadWidthEstimator()
    assert resolve_width({}).width_status == "missing"
    assert resolve_width({"width": "bad"}).width_status == "invalid"
    assert resolve_width({"width": "4;5"}).width_status == "conflicting"
    assert estimator.resolve({"overture_width": "5"}).width_m == 5
    fallback = estimator.resolve({"highway": "residential", "lanes": "2", "width": "999"})
    assert fallback.width_m == pytest.approx(6.4)
    assert fallback.requires_verification and "implausible" in fallback.limitations


@pytest.mark.parametrize("coords", [
    [(-30, 0), (0, 0), (20, 3), (30, 9), (200, 13)],
    [(-30, 0), (0, 0), (15, 0), (12, 1), (13, 20)],
])
def test_curved_and_sharp_turn_clipping(coords):
    road = build_road(LineString(coords), 6, MASK, CRS)
    assert road.surface.is_valid and road.surface.area > 0
    assert MASK.covers(road.surface)
    assert road.left.length > 0 and road.right.length > 0


@pytest.mark.parametrize("joining", [
    [(0, 0), (-10, 10)],
    [(20, 0), (20, 10)],
    [(20, -10), (20, 10)],
])
def test_connected_t_and_four_way_junctions(joining):
    patches, _ = junctions([
        ("a", LineString([(0, 0), (40, 0)]), 6, "0"),
        ("b", LineString(joining), 6, "0"),
        ("c", LineString([(50, 15), (60, 15)]), 6, "0"),
        ("bridge", LineString([(10, -10), (10, 10)]), 6, "1"),
    ], MASK)
    assert len(patches) == 1
    assert patches[0][0].is_valid
    assert patches[0][0].area == pytest.approx(28.23, abs=0.1)
    assert patches[0][1]["road_ids"] == ["a", "b"]


def test_boundary_only_layers_and_provenance(tmp_path):
    # Use realistic UTM coordinates for an independent GeoJSON round trip.
    x, y = 500000, 3100000
    mask = gpd.GeoDataFrame(geometry=[box(x-10, y-10, x+110, y+40)], crs=CRS)
    roads = gpd.GeoDataFrame({"highway": ["residential", "service"], "osm_id": [1, 2]},
        geometry=[LineString([(x, y), (x+100, y)]),
                  LineString([(x+50, y), (x+50, y+30)])], crs=CRS)
    buildings = gpd.GeoDataFrame({"source": [float("nan")]},
                                 geometry=[box(x+10, y+5, x+20, y+15)], crs=CRS)
    layers, report = build_engineering(roads, mask, CRS, buildings=buildings,
                                       options={"planning_widths": True}, coverage="incomplete")
    assert set(layers) == set(LAYERS)
    assert report["roads"]["way/1"]["width"]["m"] == 5.5
    assert report["buildings"][0]["area"]["m2"] == 100
    assert report["buildings"][0]["source"] == "OpenStreetMap"
    json.dumps(report, allow_nan=False)
    assert any(flag["flag"] == "missing_roads_or_unconfirmed_coverage" for flag in report["review_flags"])
    assert len(layers["building_service_candidates"]) == 1
    assert layers["fiber_alignments"].empty
    surfaces = list(layers["road_surfaces"].geometry) + list(layers["road_junctions"].geometry)
    assert sum(item.area for item in surfaces) == pytest.approx(
        gpd.GeoSeries(surfaces).union_all().area)
    for name, layer in layers.items():
        path = tmp_path / f"{name}.geojson"
        export_geojson(path, layer)
        document = json.loads(path.read_text(encoding="utf-8"))
        assert document["type"] == "FeatureCollection"
        if not layer.empty:
            result = gpd.read_file(path)
            assert result.crs.to_epsg() == 4326
            assert 74 < result.total_bounds[0] < 76


def test_preliminary_fiber_alignment_side_crossing_and_edit():
    center = LineString([(0, 0), (50, 0)])
    route, props = propose_alignment(center, 6, MASK, CRS, side="right", setback=2)
    assert route.bounds == pytest.approx((0, -5, 50, -5))
    assert props["length"]["m"] == 50
    assert props["approval_status"] == "preliminary_requires_survey_and_engineering_approval"
    crossing = proposed_crossings(route, LineString([(20, -10), (20, 10)]))
    assert len(crossing) == 1 and crossing[0].x == 20
    edit = LineString([(0, 8), (30, 8)])
    updated, metadata = propose_alignment(center, 6, MASK, CRS, side="left",
                                          setback=1, edited_line=edit)
    assert updated.equals(edit)
    assert metadata["alignment_source"] == "manual_edit"


def test_overture_deduplicates_and_retains_width_evidence():
    line = LineString([(75, 28), (75.001, 28)])
    primary = gpd.GeoDataFrame({"osm_id": [9]}, geometry=[line], crs=4326)
    supplemental = gpd.GeoDataFrame({"source": ["Overture Maps"], "source_id": ["segment-1"],
        "source_osm_ways": [["9"]], "overture_width": ["6"]}, geometry=[line], crs=4326)
    result = reconcile(primary, supplemental, CRS, roads=True)
    assert len(result) == 1
    assert result.iloc[0].overture_width == "6"
    assert result.iloc[0].width_source_id == "segment-1"


def test_partial_overpass_reply_and_bounded_retry(monkeypatch):
    reply = SimpleNamespace(raise_for_status=lambda: None,
        request=SimpleNamespace(url="https://example.test/interpreter"),
        json=lambda: dict(elements=[{}], remark="timed out"))
    with pytest.raises(RuntimeError, match="timed out"):
        _check_overpass_response(reply)
    tries = []

    def offline():
        tries.append(True)
        raise requests.Timeout("offline")

    monkeypatch.setenv("GIS_OVERPASS_ATTEMPTS", "3")
    monkeypatch.setattr("engine.sources.osm_fetcher.sleep", lambda _: None)
    with pytest.raises(requests.Timeout):
        _overpass_call(offline)
    assert len(tries) == 3


def test_missing_supplemental_source_is_reported(monkeypatch):
    frame = gpd.GeoDataFrame(geometry=[box(75, 28, 75.01, 28.01)], crs=4326)
    report = {"warnings": []}

    def offline(*args):
        raise RuntimeError("offline")

    monkeypatch.setattr("engine.sources.overture.fetch_overture", offline)
    roads, buildings = collect_supplemental(frame, CRS, frame, frame, report)
    assert roads is frame and buildings is frame
    assert report["source_coverage"]["overture_transportation"] == "unavailable"
    assert report["warnings"]
