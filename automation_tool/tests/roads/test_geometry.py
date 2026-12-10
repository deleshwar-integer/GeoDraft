import geopandas as gpd
import pytest
from shapely.geometry import LineString, box

from engine.roads.processor import clip_features, measure
from engine.common.exporter import export_geojson


def test_clip_reproject_and_deduplicate():
    boundary = gpd.GeoDataFrame(geometry=[box(1, 1, 2, 2)], crs=4326)
    road = LineString([(0, 1.5), (3, 1.5)])
    roads = gpd.GeoDataFrame(
        {"osm_type": ["way", "way"], "osm_id": [42, 42], "name": ["Road", "Road"]},
        geometry=[road, road], crs=4326,
    ).to_crs(3857)
    result = clip_features(roads, boundary)
    assert result.crs.to_epsg() == 4326
    assert result["name"].tolist() == ["Road"]
    assert result.geometry.iloc[0].equals_exact(LineString([(1, 1.5), (2, 1.5)]), 1e-9)


def test_clipping_drops_polygon_edge_contact(tmp_path):
    boundary = gpd.GeoDataFrame(geometry=[box(1, 1, 2, 2)], crs=4326)
    buildings = gpd.GeoDataFrame(geometry=[box(2, 1, 3, 2)], crs=4326)
    result = clip_features(buildings, boundary)
    assert result.empty
    assert export_geojson(tmp_path / "empty.geojson", result) == {
        "type": "FeatureCollection", "features": []
    }


def test_metrics():
    boundary = gpd.GeoDataFrame(
        geometry=[box(500000, 3100000, 501000, 3101000)], crs=32643
    ).to_crs(4326)
    roads = gpd.GeoDataFrame(
        geometry=[LineString([(500000, 3100500), (501000, 3100500)])], crs=32643
    ).to_crs(4326)
    result = measure(boundary, roads)
    assert result["metric_crs"] == "EPSG:32643"
    assert result["boundary_area_km2"] == pytest.approx(1 / 0.9996**2, abs=1e-6)
    assert result["mapped_road_line_length_km"] == pytest.approx(1 / 0.9996, abs=1e-6)
    assert result["boundary_perimeter_m"] == pytest.approx(4000 / 0.9996, abs=0.001)
