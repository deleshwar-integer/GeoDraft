import json
from types import SimpleNamespace

import geopandas as gpd
import pytest
import requests
from shapely.geometry import box, mapping

from engine.sources import regrid


@pytest.fixture
def boundary():
    return gpd.GeoDataFrame(geometry=[box(-83.074, 42.364, -83.072, 42.366)], crs=4326)


def response(monkeypatch, features, status=200):
    calls = []
    def post(url, **kwargs):
        calls.append((url, kwargs))
        return SimpleNamespace(status_code=status, json=lambda: {"parcels": {"type": "FeatureCollection", "features": features}})
    monkeypatch.setattr(regrid.requests, "post", post)
    return calls


def parcel(geometry=None):
    return {"type": "Feature", "id": 42, "geometry": mapping(geometry or box(-83.075, 42.363, -83.073, 42.365)),
            "properties": {"fields": {"ll_uuid": "parcel-1", "parcelnumb": "123", "address": "Example"}}}


def test_original_outline_deduplication_and_server_only_token(monkeypatch, boundary):
    original = parcel()
    calls = response(monkeypatch, [original, original])
    frame, report = regrid.fetch_parcels(boundary, "secret")
    assert len(frame) == 1
    assert frame.geometry.iloc[0].equals(box(-83.075, 42.363, -83.073, 42.365))
    assert frame.parcel_number.iloc[0] == "123"
    assert report["returned_count"] == 2
    assert report["status"] == "success"
    assert "secret" not in frame.to_json() + json.dumps(report)
    assert calls[0][1]["headers"]["x-regrid-token"] == "secret"
    assert "token" not in calls[0][1]["params"]
    assert calls[0][1]["allow_redirects"] is False


def test_cap_is_explicitly_incomplete_without_more_requests(monkeypatch, boundary):
    calls = response(monkeypatch, [parcel()])
    _, report = regrid.fetch_parcels(boundary, "secret", limit=1)
    assert report["status"] == "possibly_truncated"
    assert len(calls) == 1


def test_empty_response(monkeypatch, boundary):
    response(monkeypatch, [])
    frame, report = regrid.fetch_parcels(boundary, "secret")
    assert frame.empty
    assert report["status"] == "empty"


@pytest.mark.parametrize("status", [401, 403, 429, 500, 302])
def test_http_failures_hide_body_and_credentials(monkeypatch, boundary, status):
    response(monkeypatch, [], status)
    with pytest.raises(regrid.RegridError, match=f"HTTP {status}") as error:
        regrid.fetch_parcels(boundary, "secret")
    assert "secret" not in str(error.value)


def test_network_failure_is_redacted(monkeypatch, boundary):
    def fail(*args, **kwargs):
        raise requests.ConnectionError("secret")
    monkeypatch.setattr(regrid.requests, "post", fail)
    with pytest.raises(regrid.RegridError) as error:
        regrid.fetch_parcels(boundary, "secret")
    assert "secret" not in str(error.value)


def test_invalid_geometry_is_not_silently_accepted(monkeypatch, boundary):
    bad = parcel()
    bad["geometry"] = {"type": "Point", "coordinates": [-83.073, 42.365]}
    response(monkeypatch, [bad])
    with pytest.raises(regrid.RegridError, match="invalid parcel response"):
        regrid.fetch_parcels(boundary, "secret")


def test_large_area_does_not_call_api(monkeypatch):
    calls = response(monkeypatch, [])
    boundary = gpd.GeoDataFrame(geometry=[box(-84, 42, -83, 43)], crs=4326)
    with pytest.raises(regrid.RegridError, match="80 square miles"):
        regrid.fetch_parcels(boundary, "secret")
    assert not calls


def test_optional_failure_writes_empty_layer_and_warning(monkeypatch, boundary, tmp_path):
    monkeypatch.setattr(regrid, "settings", lambda: {"REGRID_API_KEY": "secret"})
    response(monkeypatch, [], 403)
    report = {"warnings": []}
    regrid.save_run_parcels(tmp_path, boundary, report, {"regrid_parcels": True})
    assert report["regrid"]["status"] == "unavailable"
    assert json.loads((tmp_path / "parcels.geojson").read_text())["features"] == []
    assert "secret" not in json.dumps(report)


@pytest.mark.parametrize("options", [None, {}, {"regrid_parcels": False}, {"regrid_parcels": "false"}])
def test_disabled_run_never_calls_api(monkeypatch, boundary, tmp_path, options):
    monkeypatch.setattr(regrid, "settings", lambda: {"REGRID_API_KEY": "secret"})
    calls = response(monkeypatch, [])
    report = {"warnings": []}
    regrid.save_run_parcels(tmp_path, boundary, report, options)
    assert not calls
    assert report["regrid"]["status"] == "disabled"


def test_parcels_reach_cad_preview_and_saved_review(monkeypatch, tmp_path):
    import ezdxf
    from tests.pipeline.test_stage_a_extraction import test_existing_cli_and_disconnected_zones_are_extracted_offline
    from engine.pipeline.review import review_run
    monkeypatch.setattr(regrid, "settings", lambda: {"REGRID_API_KEY": "test-secret"})
    original_save = regrid.save_run_parcels
    monkeypatch.setattr(regrid, "save_run_parcels",
                        lambda staging, boundary, report, options=None: original_save(
                            staging, boundary, report, {**(options or {}), "regrid_parcels": True}))
    response(monkeypatch, [parcel(box(77.216, 28.631, 77.217, 28.632))])
    test_existing_cli_and_disconnected_zones_are_extracted_offline(monkeypatch, tmp_path, False)
    output = tmp_path / "results"
    drawing = ezdxf.readfile(output / "da_drafting.dxf")
    assert len(drawing.modelspace().query('LWPOLYLINE[layer=="REGRID_PARCELS"]')) == 1
    assert "Parcel boundaries" in (output / "preview.html").read_text(encoding="utf-8")
    reviewed = tmp_path / "parcel_reviewed"
    reviewed.mkdir()
    def fail(*args, **kwargs):
        pytest.fail("Saved review must not call Regrid again")
    monkeypatch.setattr(regrid.requests, "post", fail)
    review_run(output, reviewed, None, None, {})
    assert json.loads((reviewed / "parcels.geojson").read_text())["features"]
    assert len(ezdxf.readfile(reviewed / "da_drafting.dxf").modelspace().query('LWPOLYLINE[layer=="REGRID_PARCELS"]')) == 1
