"""Google's own Street View in the review map: where its key comes from, and that it never gets saved."""
import json
from threading import Thread
from uuid import uuid4

import pytest
import requests

from app import config, server
from engine.sources.google_satellite import GoogleSatellite, read_setting

FAKE_KEY = "AIzaSyFAKE-KEY-FOR-TESTS-ONLY-000000"
SQUARE = {"type": "FeatureCollection", "features": [{
    "type": "Feature", "properties": {},
    "geometry": {"type": "Polygon", "coordinates": [[[-87.91, 42.42], [-87.90, 42.42], [-87.90, 42.43],
                                                      [-87.91, 42.43], [-87.91, 42.42]]]}}]}
EMPTY = {"type": "FeatureCollection", "features": []}


@pytest.fixture
def clean_env(monkeypatch):
    for name in ("GOOGLE_MAPS_API_KEY", "GOOGLE_MAPS_BROWSER_API_KEY"):
        monkeypatch.delenv(name, raising=False)


def test_the_page_uses_the_same_key_unless_a_separate_browser_key_is_set(tmp_path, clean_env, monkeypatch):
    env = tmp_path / ".env"
    env.write_text('export GOOGLE_MAPS_API_KEY="server-key"\n', encoding="utf-8")
    assert GoogleSatellite(env).browser_key == "server-key"
    env.write_text("GOOGLE_MAPS_API_KEY=server-key\nGOOGLE_MAPS_BROWSER_API_KEY=browser-key\n", encoding="utf-8")
    assert GoogleSatellite(env).browser_key == "browser-key"
    assert GoogleSatellite(env).key == "server-key"          # tiles still use the server key
    monkeypatch.setenv("GOOGLE_MAPS_BROWSER_API_KEY", "from-environment")
    assert GoogleSatellite(env).browser_key == "from-environment"
    monkeypatch.delenv("GOOGLE_MAPS_BROWSER_API_KEY")
    assert read_setting("GOOGLE_MAPS_API_KEY", tmp_path / "missing.env") == ""
    assert GoogleSatellite(tmp_path / "missing.env").browser_key == ""     # nothing configured: no Google Street View


def serve_preview(tmp_path, monkeypatch, satellite):
    runs = tmp_path / "runs"
    run = uuid4().hex
    folder = runs / run
    folder.mkdir(parents=True)
    for name, data in (("boundary", SQUARE), ("roads", EMPTY), ("buildings", EMPTY)):
        (folder / f"{name}.geojson").write_text(json.dumps(data), encoding="utf-8")
    saved = folder / "preview.html"
    saved.write_text("<html>saved preview</html>", encoding="utf-8")
    monkeypatch.setattr(config, "RUNS", runs)
    with server.Server(("127.0.0.1", 0)) as app:
        app.google_satellite = satellite
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        try:
            page = requests.get(f"http://127.0.0.1:{app.server_port}/runs/{run}/preview.html", timeout=20)
        finally:
            app.shutdown()
            worker.join(timeout=5)
    return page, saved


class Satellite:
    endpoint = "/api/google-satellite/test"

    def __init__(self, browser_key):
        self.browser_key = browser_key


def test_served_preview_gets_the_key_but_the_saved_file_never_does(tmp_path, monkeypatch):
    page, saved = serve_preview(tmp_path, monkeypatch, Satellite(FAKE_KEY))
    assert page.status_code == 200
    assert f'const googleKey = "{FAKE_KEY}";' in page.text
    assert page.headers["Cache-Control"] == "no-store"          # not kept by the browser either
    assert FAKE_KEY not in saved.read_text(encoding="utf-8")


def test_without_a_key_the_page_keeps_the_basic_street_view(tmp_path, monkeypatch):
    page, _ = serve_preview(tmp_path, monkeypatch, Satellite(""))
    assert "const googleKey = null;" in page.text and "AIza" not in page.text
