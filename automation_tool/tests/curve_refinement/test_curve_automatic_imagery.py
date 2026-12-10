"""Automation coverage for USGS capture selection and saved-run HTTP requests."""
import json

import pytest

pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from shapely.geometry import box

from engine.curve_refinement import automatic_imagery


def test_automatic_overview_rejects_outside_coverage_without_download(monkeypatch):
    monkeypatch.setattr(automatic_imagery, "export_image",
                        lambda *args, **kwargs: pytest.fail("Requested an out-of-coverage image"))
    with pytest.raises(ValueError, match="contiguous U.S."):
        automatic_imagery.overview(box(72.8, 19.0, 72.9, 19.1))


def test_capture_selects_the_latest_sufficient_resolution(monkeypatch):
    def attributes(identifier, year, gsd):
        return {"attributes": {"OBJECTID": identifier, "Year": year, "resolution_value": gsd,
                               "resolution_units": "METER", "Category": 1}}

    class Response:
        def __enter__(self):
            return self

        def __exit__(self, *exc):
            pass

        def raise_for_status(self):
            pass

        def json(self):
            return {"catalogItems": {"features": [attributes(1, 2019, .6), attributes(2, 2024, 1),
                                                 attributes(3, 2021, .6)]}}

    def identify(url, *, params, timeout, stream):
        assert url == automatic_imagery.SERVICE + "/identify"
        assert json.loads(params["geometry"])["spatialReference"] == {"wkid": 32616}
        return Response()

    monkeypatch.setattr(automatic_imagery.requests, "get", identify)
    capture = automatic_imagery.capture_for(440000, 4690000, 32616, .65)
    assert capture["OBJECTID"] == 3
