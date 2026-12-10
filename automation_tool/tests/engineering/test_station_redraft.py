import geopandas as gpd
import pytest
from pyproj import Transformer
from shapely.geometry import LineString, Point, box

from engine.roads.curve_review import review_points
from engine.engineering.station_redraft import rebuild_station_road


def test_straight_road_gets_three_stable_width_checkpoints():
    line = LineString([(700010, 3000000), (700110, 3000000)])
    frame = gpd.GeoDataFrame([{"road_id": "way/1", "geometry": line}], crs=32643)
    stations = review_points(frame)
    assert stations["station_m"].tolist() == [16.67, 50.0, 83.33]
    assert stations["checkpoint_id"].tolist() == review_points(frame)["checkpoint_id"].tolist()


def test_measured_profile_moves_center_and_widens_through_tangent_curve():
    crs = 32643
    inverse = Transformer.from_crs(crs, 4326, always_xy=True)
    vertices = [(700010, 3000000), (700050, 3000000), (700050, 3000040)]
    stations = [
        ((700020, 3000000), 6, None),
        (vertices[1], 7, 10),
        ((700050, 3000030), 8, None),
    ]
    entries = [
        {"point": list(inverse.transform(*point)), "width_m": width, "offset_m": 1, "radius_m": radius}
        for point, width, radius in stations
    ]
    line = LineString(vertices)
    boundary = box(699990, 2999980, 700080, 3000060)
    result = rebuild_station_road(line, entries, boundary, crs, 7)
    assert result.surface.is_valid
    assert result.centerline.distance(Point(vertices[1])) > 1
    assert result.centerline.distance(Point(700025, 3000001)) < 0.01
    assert result.left.distance(Point(700020, 3000004)) < 0.01
    assert result.right.distance(Point(700053, 3000030)) < 0.01
    entries[1]["radius_m"] = 100
    with pytest.raises(ValueError, match="Radius is too large"):
        rebuild_station_road(line, entries, boundary, crs, 7)

def test_radius_and_span_create_curve_on_straight_base():
    crs = 32643
    inverse = Transformer.from_crs(crs, 4326, always_xy=True)
    line = LineString([(700000, 3000000), (700100, 3000000)])
    boundary = box(699980, 2999980, 700120, 3000030)
    checkpoint = {
        "point": list(inverse.transform(700050, 3000000)), "width_m": 4,
        "offset_m": 0, "radius_m": 20, "span_m": 20, "bend_side": "left",
    }
    result = rebuild_station_road(line, [checkpoint], boundary, crs, 4)
    assert result.surface.is_valid
    assert result.centerline.distance(Point(700040, 3000000)) < 0.01
    assert result.centerline.distance(Point(700060, 3000000)) < 0.01
    assert result.centerline.bounds[3] - 3000000 == pytest.approx(20 - 300**0.5, abs=0.02)
    checkpoint["bend_side"] = "right"
    reverse = rebuild_station_road(line, [checkpoint], boundary, crs, 4)
    assert 3000000 - reverse.centerline.bounds[1] == pytest.approx(20 - 300**0.5, abs=0.02)
