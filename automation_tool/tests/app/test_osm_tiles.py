import json
import os
import time

import pytest
import requests

from app.routes import osm_tiles

PNG = b"\x89PNG\r\n\x1a\n tile"


class FakeHandler:
    """Records what a route sends, in place of the HTTP request handler."""

    def __init__(self, path):
        self.path = path
        self.status = None
        self.headers_sent = {}
        self.body = b""
        self.wfile = self

    def send_response(self, status):
        self.status = status

    def send_header(self, name, value):
        self.headers_sent[name] = value

    def end_headers(self):
        pass

    def write(self, data):
        self.body += data

    def send_json(self, status, document):
        self.status = status
        self.body = json.dumps(document).encode()


class FakeResponse:
    def __init__(self, status=200, content=PNG, content_type="image/png"):
        self.status_code = status
        self.content = content
        self.headers = {"Content-Type": content_type}


@pytest.fixture
def upstream(tmp_path, monkeypatch):
    monkeypatch.setattr(osm_tiles, "CACHE", tmp_path)
    calls = []
    replies = []

    def fake_get(url, timeout, headers):
        calls.append((url, headers))
        reply = replies.pop(0) if replies else FakeResponse()
        if isinstance(reply, Exception):
            raise reply
        return reply

    monkeypatch.setattr(osm_tiles.requests, "get", fake_get)
    return calls, replies


def serve(path):
    handler = FakeHandler(path)
    assert osm_tiles.handle(handler) is True
    return handler


def test_other_paths_are_left_to_other_routes():
    assert osm_tiles.handle(FakeHandler("/api/google-satellite")) is False


def test_a_tile_is_fetched_with_the_app_named_and_then_served_from_the_cache(upstream, tmp_path):
    calls, _ = upstream
    first = serve("/api/osm-tiles/18/67059/96889.png")
    second = serve("/api/osm-tiles/18/67059/96889.png")
    assert first.status == second.status == 200
    assert first.body == second.body == PNG
    assert first.headers_sent["Content-Type"] == "image/png"
    assert len(calls) == 1
    url, headers = calls[0]
    assert url == "https://tile.openstreetmap.org/18/67059/96889.png"
    assert headers["User-Agent"].startswith("GeoDraftAutomationTool/")
    assert (tmp_path / "18" / "67059" / "96889.png").read_bytes() == PNG


@pytest.mark.parametrize("path", [
    "/api/osm-tiles/20/0/0.png",
    "/api/osm-tiles/2/4/0.png",
    "/api/osm-tiles/2/0/4.png",
    "/api/osm-tiles/2/0/0.jpg",
    "/api/osm-tiles/../../etc/passwd",
])
def test_anything_but_a_tile_is_refused_without_asking_openstreetmap(upstream, path):
    calls, _ = upstream
    assert serve(path).status == 400
    assert calls == []


def test_a_blocked_or_failed_answer_is_not_cached(upstream, tmp_path):
    calls, replies = upstream
    replies.extend([FakeResponse(status=403), requests.ConnectionError("offline")])
    assert serve("/api/osm-tiles/1/0/0.png").status == 502
    assert serve("/api/osm-tiles/1/0/0.png").status == 502
    assert len(calls) == 2
    assert not (tmp_path / "1" / "0" / "0.png").exists()


def test_a_stale_tile_is_refreshed_or_served_when_openstreetmap_is_unreachable(upstream, tmp_path):
    calls, replies = upstream
    tile = tmp_path / "3" / "1" / "2.png"
    tile.parent.mkdir(parents=True)
    tile.write_bytes(b"old")
    week_ago = time.time() - osm_tiles.MAX_AGE_SECONDS - 60
    os.utime(tile, (week_ago, week_ago))

    replies.append(requests.Timeout("slow"))
    assert serve("/api/osm-tiles/3/1/2.png").body == b"old"

    assert serve("/api/osm-tiles/3/1/2.png").body == PNG
    assert tile.read_bytes() == PNG
    assert len(calls) == 2
