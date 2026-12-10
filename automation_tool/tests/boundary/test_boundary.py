import json

import pytest

from engine.boundary.core import load_boundary


def test_sample_boundary():
    result = load_boundary("data/sample_boundary.geojson")
    assert result.crs.to_epsg() == 4326
    assert result.geom_type.tolist() == ["Polygon"]
    assert result.is_valid.all()


@pytest.mark.parametrize(("document", "message"), [
    ("{", "Invalid boundary"),
    ('{"type":"Polygon","coordinates":[[[0,0],[1,0],[1,1],[0,1]]]}',
     "rings must be closed"),
    ('{"type":"Point","coordinates":[2,3]}', "Polygon or MultiPolygon"),
    ('{"type":"Polygon","coordinates":[]}', "empty or invalid"),
    ('{"type":"FeatureCollection","features":[]}', "no geometries"),
    ('{"type":"Polygon","crs":null}', "Invalid boundary"),
    (json.dumps({"type": "Polygon", "crs": {"type": "name",
                 "properties": {"name": "EPSG:999999"}}}), "Invalid boundary"),
    (json.dumps({"type": "Polygon",
                 "coordinates": [[[0, 0], [1, 1], [0, 1], [1, 0], [0, 0]]]}),
     "empty or invalid"),
])
def test_reject_bad_boundary(tmp_path, document, message):
    path = tmp_path / "bad.geojson"
    path.write_text(document, encoding="utf-8")
    with pytest.raises(ValueError, match=message):
        load_boundary(path)


def test_missing_file(tmp_path):
    with pytest.raises(ValueError, match="does not exist"):
        load_boundary(tmp_path / "missing.geojson")
