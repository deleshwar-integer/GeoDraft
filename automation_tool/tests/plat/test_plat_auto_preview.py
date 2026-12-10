"""Automatic preview must keep unmatched field observations visible and explained."""
import geopandas as gpd
from shapely.geometry import LineString

from engine.plat.auto_preview import generate_preview, names_match


def test_auto_preview_uses_saved_alignment_without_network(tmp_path, monkeypatch):
    runs = tmp_path / "runs"
    job = runs / "saved"
    job.mkdir(parents=True)
    gpd.GeoDataFrame({"name": ["North Example Road"]},
                     geometry=[LineString([(-88, 42), (-88, 42.001), (-87.9999, 42.002)])],
                     crs=4326).to_file(job / "road_centerlines.geojson")
    monkeypatch.setattr("engine.plat.auto_preview.osm_centerlines", lambda *_: None)
    field = {"unit": "ft", "observations": [
        {"fid": 1, "road": "N Example Rd", "lon_lat": [-88, 42.0003], "row_width": 40, "boc_width": 20},
        {"fid": 2, "road": "North Example Road", "lon_lat": [-88, 42.0006], "row_width": 44, "boc_width": 21, "eoc_width": 17},
        {"fid": 3, "road": "Unmatched Lane", "lon_lat": [-88, 42.0006], "row_width": 40},
    ]}
    features, report = generate_preview(field, runs, tmp_path)
    assert (report["covered"], report["points"], report["roads"]) == (2, 3, 1)
    assert report["uncovered"] == [{"fid": 3, "road": "Unmatched Lane", "reason": "no nearby named centerline"}]
    midpoints = [feature for feature in features if feature["properties"]["feature"] == "boc_midpoint"]
    assert [point["properties"]["field_fid"] for point in midpoints] == [1, 2]
    features = [feature for feature in features if feature["geometry"]["type"] == "LineString"]
    assert {feature["properties"]["side"] for feature in features} == {"left", "right"}
    assert all(feature["properties"]["status"] == "auto_preview" for feature in features)
    expected = {"ROW": [1, 2], "BOC": [1, 2], "EOC": [2]}
    assert len(features) == 6
    assert all(feature["properties"]["field_fids"] == expected[feature["properties"]["feature"]]
               for feature in features)
    assert report["layers"]["BOC"]["covered"] == 2
    assert report["layers"]["EOC"]["covered"] == 1
    assert report["layers"]["EOC"]["uncovered"][0]["reason"] == "EOC width missing or invalid"


def test_name_match_keeps_direction_and_street_type():
    assert names_match("North Delaney Road", "North Delany Road") == 2
    assert names_match("North Example Road", "South Example Road") is None
    assert names_match("North Example Road", "North Example Drive") is None
