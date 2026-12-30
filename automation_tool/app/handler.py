"""HTTP request handler: shared response helpers and the GET/POST route tables."""
from http.server import BaseHTTPRequestHandler
import json

from app.routes import exports, features, json_api, osm_tiles, parcels, plats, runs, satellite, smart_drafting, stage_two, static


class Handler(BaseHTTPRequestHandler):
    def send_data(self, status, body, content_type, download_name=None):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if download_name:
            self.send_header("Content-Disposition", f'attachment; filename="{download_name}"')
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, status, document):
        self.send_data(status, json.dumps(document).encode(), "application/json")

    def local_host(self):
        host = self.headers.get("Host", "").split(":", 1)[0].lower()
        if host in {"127.0.0.1", "localhost"}:
            return True
        self.send_json(403, {"error": "Open the app using its local address."})
        return False

    def do_POST(self):
        if not self.local_host():
            return
        for route in POST_ROUTES:
            if route(self):
                return
        self.send_json(404, {"error": "Unknown endpoint."})

    def do_GET(self):
        if not self.local_host():
            return
        for route in GET_ROUTES:
            if route(self):
                return
        self.send_json(404, {"error": "Run or output not found."})


# Routes are tried in order. Each returns True once it has answered the request.
POST_ROUTES = (features.handle, plats.handle_post, stage_two.handle_post,
               runs.handle_manual_draft, smart_drafting.handle_post, json_api.handle)
GET_ROUTES = (parcels.handle_get, osm_tiles.handle, features.handle, static.handle, satellite.handle, plats.handle_get,
              stage_two.handle_get, smart_drafting.handle_get, exports.handle, runs.handle_get)
