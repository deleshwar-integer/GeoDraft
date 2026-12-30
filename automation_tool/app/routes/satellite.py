"""Google satellite tile and viewport proxy for the review map."""
import json
import re
from urllib.parse import parse_qs, urlsplit

import requests


def serve(handler):
    imagery = handler.server.google_satellite
    url = urlsplit(handler.path)
    prefix = imagery.endpoint
    if not prefix or not url.path.startswith(prefix + "/"):
        handler.send_json(404, {"error": "Satellite preview endpoint not found."})
        return
    path = url.path[len(prefix):]
    tile = re.fullmatch(r"/([0-9]{1,2})/([0-9]{1,7})/([0-9]{1,7})", path)
    try:
        if tile:
            body, content_type, headers = imagery.tile(*map(int, tile.groups()), include_headers=True)
            handler.send_response(200)
            handler.send_header("Content-Type", content_type)
            handler.send_header("Content-Length", str(len(body)))
            handler.send_header("Cache-Control", headers.pop("Cache-Control", "no-store"))
            for name, value in headers.items():
                handler.send_header(name, value)
            handler.send_header("X-Content-Type-Options", "nosniff")
            handler.end_headers()
            handler.wfile.write(body)
            return
        if path != "/viewport":
            handler.send_json(404, {"error": "Satellite preview endpoint not found."})
            return
        payload = imagery.viewport(parse_qs(url.query, max_num_fields=5))
        code = 200
    except requests.HTTPError as error:
        upstream = error.response.status_code
        payload = {"error": f"Google satellite request failed (HTTP {upstream}). Check Map Tiles API access."}
        code = 502
    except (requests.RequestException, ValueError, KeyError, IndexError):
        payload = {"error": "Google satellite imagery is unavailable for this view."}
        code = 502
    content = json.dumps(payload).encode("utf-8")
    handler.send_response(code)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(content)))
    handler.send_header("Cache-Control", "no-store")
    # The preview iframe has an opaque origin and a per-server capability URL.
    if handler.headers.get("Origin") == "null":
        handler.send_header("Access-Control-Allow-Origin", "null")
    handler.end_headers()
    handler.wfile.write(content)


def handle(handler):
    if urlsplit(handler.path).path == "/api/google-satellite":
        # The tile address is a per-server secret. The workbench's API server reads it here and proxies the tiles,
        # so it never reaches a browser. It is null when no Google key is configured.
        handler.send_json(200, {"endpoint": handler.server.google_satellite.endpoint})
        return True
    if urlsplit(handler.path).path == "/api/google-street-view":
        # The key for Google's Maps JavaScript API, which runs in the browser (Street View). GOOGLE_MAPS_BROWSER_API_KEY
        # lets a separate key that is restricted to this site's address be used; it defaults to the tile key.
        handler.send_json(200, {"key": getattr(handler.server.google_satellite, "browser_key", None) or None})
        return True
    if handler.path.startswith("/api/google-satellite/"):
        serve(handler)
        return True
    return False
