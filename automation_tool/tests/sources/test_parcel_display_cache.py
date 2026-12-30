import json
import os

import geopandas as gpd
import pytest
from shapely.geometry import LineString

from engine.sources.parcels import display

EMPTY = '{"type":"FeatureCollection","features":[]}'


@pytest.fixture
def run(tmp_path):
    for name in ("boundary.geojson", "parcel_source.geojson", "plat_row_edges.geojson"):
        (tmp_path / name).write_text(EMPTY, encoding="utf-8")
    (tmp_path / "parcels.geojson").write_text('{"type":"FeatureCollection","features":[],"saved":true}', encoding="utf-8")
    return tmp_path


@pytest.fixture
def builds(monkeypatch):
    calls = []
    monkeypatch.setattr("engine.sources.parcels.service.query_boundary", lambda data: data)

    def rebuild(folder, boundary):
        calls.append(folder)
        return gpd.GeoDataFrame({"n": [len(calls)]}, geometry=[LineString([(0, 0), (1, 1)])], crs=4326)

    monkeypatch.setattr(display, "saved_parcel_lines", rebuild)
    return calls


def report(folder, version):
    (folder / "report.json").write_text(json.dumps({"parcel_display": {"logic_version": version}}), encoding="utf-8")


def test_a_run_saved_by_the_current_cleanup_is_served_without_trimming_again(run, builds):
    report(run, display.logic_version())
    assert json.loads(display.cached_parcel_display(run))["saved"] is True
    assert builds == []


def test_an_older_run_is_trimmed_once_then_served_from_the_cache(run, builds):
    report(run, "older-code")
    first = display.cached_parcel_display(run)
    assert display.cached_parcel_display(run) == first
    assert len(builds) == 1
    assert (run / display.DISPLAY_CACHE).read_bytes() == first


def test_a_changed_input_or_cleanup_code_rebuilds_the_lines(run, builds, monkeypatch):
    display.cached_parcel_display(run)  # no report: treated as an older run
    row = run / "plat_row_edges.geojson"
    row.write_text(EMPTY + " ", encoding="utf-8")
    os.utime(row, ns=(row.stat().st_atime_ns, row.stat().st_mtime_ns + 10**9))
    display.cached_parcel_display(run)
    monkeypatch.setattr(display, "logic_version", lambda: "new-code")
    display.cached_parcel_display(run)
    assert len(builds) == 3


def test_a_run_folder_that_cannot_be_written_still_gets_its_lines(run, builds, monkeypatch):
    def refuse(path, data):
        raise PermissionError(path)

    monkeypatch.setattr(display, "_write_atomic", refuse)
    assert json.loads(display.cached_parcel_display(run))["features"]
    assert not (run / display.DISPLAY_CACHE).exists()
