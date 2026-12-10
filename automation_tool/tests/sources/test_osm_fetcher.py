import geopandas as gpd
import pytest
from shapely.geometry import box

from engine.sources.osm_fetcher import InsufficientResponseError, fetch_roads


@pytest.mark.parametrize(("message", "empty"), [
    ("No matching features. Check query location, tags, and log.", True),
    ("Overpass API did not return a dict of results.", False),
])
def test_distinguish_empty_from_failed_query(monkeypatch, message, empty):
    def query(*args):
        raise InsufficientResponseError(message)

    monkeypatch.setattr("osmnx.features_from_polygon", query)
    boundary = gpd.GeoDataFrame(geometry=[box(1, 1, 2, 2)], crs=4326)
    if empty:
        assert fetch_roads(boundary).empty
    else:
        with pytest.raises(RuntimeError, match="OpenStreetMap highway query failed"):
            fetch_roads(boundary)
