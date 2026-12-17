"""The workbench's API server learns where the Google tiles are from the engine; a browser never does."""
from threading import Thread

import requests

from app import server
from engine.sources.google_satellite import GoogleSatellite


def get_endpoint(satellite):
    with server.Server(("127.0.0.1", 0)) as app:
        app.google_satellite = satellite
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        try:
            return requests.get(f"http://127.0.0.1:{app.server_port}/api/google-satellite", timeout=10)
        finally:
            app.shutdown()
            worker.join(timeout=5)


def test_it_reports_the_tile_address_when_a_key_is_configured(tmp_path, monkeypatch):
    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
    env = tmp_path / ".env"
    env.write_text("GOOGLE_MAPS_API_KEY=server-key\n", encoding="utf-8")
    satellite = GoogleSatellite(env)
    reply = get_endpoint(satellite)
    assert reply.status_code == 200
    assert reply.json() == {"endpoint": satellite.endpoint}
    assert satellite.endpoint.startswith("/api/google-satellite/")
    assert "server-key" not in reply.text


def test_it_reports_nothing_without_a_key(tmp_path, monkeypatch):
    monkeypatch.delenv("GOOGLE_MAPS_API_KEY", raising=False)
    reply = get_endpoint(GoogleSatellite(tmp_path / "missing.env"))
    assert reply.status_code == 200
    assert reply.json() == {"endpoint": None}


def get_street_view_key(satellite):
    with server.Server(("127.0.0.1", 0)) as app:
        app.google_satellite = satellite
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        try:
            return requests.get(f"http://127.0.0.1:{app.server_port}/api/google-street-view", timeout=10)
        finally:
            app.shutdown()
            worker.join(timeout=5)


def test_street_view_uses_the_separate_browser_key_when_there_is_one(tmp_path, monkeypatch):
    for name in ("GOOGLE_MAPS_API_KEY", "GOOGLE_MAPS_BROWSER_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    env = tmp_path / ".env"
    env.write_text("GOOGLE_MAPS_API_KEY=tile-key\nGOOGLE_MAPS_BROWSER_API_KEY=browser-key\n", encoding="utf-8")
    reply = get_street_view_key(GoogleSatellite(env))
    assert reply.json() == {"key": "browser-key"}
    assert "tile-key" not in reply.text


def test_street_view_falls_back_to_the_tile_key_and_reports_nothing_without_one(tmp_path, monkeypatch):
    for name in ("GOOGLE_MAPS_API_KEY", "GOOGLE_MAPS_BROWSER_API_KEY"):
        monkeypatch.delenv(name, raising=False)
    env = tmp_path / ".env"
    env.write_text("GOOGLE_MAPS_API_KEY=only-key\n", encoding="utf-8")
    assert get_street_view_key(GoogleSatellite(env)).json() == {"key": "only-key"}
    assert get_street_view_key(GoogleSatellite(tmp_path / "missing.env")).json() == {"key": None}


def test_tile_preserves_upstream_cache_headers(tmp_path, monkeypatch):
    satellite = GoogleSatellite(tmp_path / "missing.env")
    monkeypatch.setattr(satellite, "_params", lambda: {})
    response = requests.Response()
    response.status_code = 200
    response._content = b"tile"
    response.headers.update({"Content-Type": "image/jpeg", "Cache-Control": "private, max-age=120", "Age": "10"})
    monkeypatch.setattr(satellite, "_get", lambda *args, **kwargs: response)
    assert satellite.tile(5, 1, 2) == (b"tile", "image/jpeg")
    assert satellite.tile(5, 1, 2, include_headers=True) == (
        b"tile", "image/jpeg", {"Cache-Control": "private, max-age=120", "Age": "10"})
