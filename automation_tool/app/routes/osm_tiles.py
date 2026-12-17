"""OpenStreetMap street tiles for the maps, fetched by this server and cached on disk.

tile.openstreetmap.org refuses tile requests that carry no Referer, and some viewers (such as previews embedded in an
editor) send none, so the street map came up as "Access blocked". The maps ask for tiles here instead. This server names
the app in its User-Agent, keeps each tile for a week, and makes at most two requests to OpenStreetMap at a time, as the
tile usage policy asks: https://operations.osmfoundation.org/policies/tiles/
"""
import os
import re
import time
from threading import BoundedSemaphore
from urllib.parse import urlsplit

import requests

from app import config

PREFIX = "/api/osm-tiles/"
UPSTREAM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
USER_AGENT = "GeoDraftAutomationTool/1.0 (local GIS drafting tool; python-requests)"
CACHE = config.ROOT / "cache" / "osm_tiles"
MAX_AGE_SECONDS = 7 * 24 * 3600
MAX_ZOOM = 19
TIMEOUT_SECONDS = 15
_TILE = re.compile(r"/api/osm-tiles/(\d{1,2})/(\d{1,7})/(\d{1,7})\.png")
_upstream_slots = BoundedSemaphore(2)


def _cached(path):
    """The cached tile and whether it is still fresh, or (None, False)."""
    try:
        return path.read_bytes(), time.time() - path.stat().st_mtime < MAX_AGE_SECONDS
    except OSError:
        return None, False


def _fetch(z, x, y):
    """The tile from OpenStreetMap, or None when it could not be had."""
    with _upstream_slots:
        try:
            response = requests.get(UPSTREAM.format(z=z, x=x, y=y), timeout=TIMEOUT_SECONDS,
                                    headers={"User-Agent": USER_AGENT})
        except requests.RequestException:
            return None
    if response.status_code != 200 or not response.headers.get("Content-Type", "").startswith("image/png"):
        return None
    return response.content


def _store(path, body):
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f"{path.name}.{os.getpid()}.{time.monotonic_ns()}.tmp")
        temporary.write_bytes(body)
        os.replace(temporary, path)
    except OSError:
        pass  # A tile that cannot be cached is still served.


def _send_tile(handler, body):
    handler.send_response(200)
    handler.send_header("Content-Type", "image/png")
    handler.send_header("Content-Length", str(len(body)))
    handler.send_header("Cache-Control", "public, max-age=86400")
    handler.send_header("X-Content-Type-Options", "nosniff")
    handler.end_headers()
    handler.wfile.write(body)


def handle(handler):
    path = urlsplit(handler.path).path
    if not path.startswith(PREFIX):
        return False
    match = _TILE.fullmatch(path)
    z, x, y = map(int, match.groups()) if match else (None, None, None)
    if match is None or z > MAX_ZOOM or x >= 2 ** z or y >= 2 ** z:
        handler.send_json(400, {"error": "That is not a map tile."})
        return True
    tile_path = CACHE / str(z) / str(x) / f"{y}.png"
    body, fresh = _cached(tile_path)
    if not fresh:
        fetched = _fetch(z, x, y)
        if fetched is not None:
            body = fetched
            _store(tile_path, body)
    if body is None:
        # A stale tile is served above when OpenStreetMap is unreachable; with none cached there is nothing to show.
        handler.send_json(502, {"error": "OpenStreetMap tiles are unavailable right now."})
        return True
    _send_tile(handler, body)
    return True
