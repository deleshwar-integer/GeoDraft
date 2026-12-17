"""Serve on-demand Google satellite imagery for the local drafting preview."""
import math
import os
from secrets import token_urlsafe
from threading import Lock
from time import time

import requests


def read_setting(name, env_path):
    """A setting from the environment, else from the first matching line of the .env file."""
    value = os.getenv(name, "").strip()
    if not value and env_path.is_file():
        for line in env_path.read_text(encoding="utf-8-sig").splitlines():
            key, _, text = line.strip().removeprefix("export ").partition("=")
            if key.strip() == name:
                return text.strip().strip(chr(34) + chr(39))
    return value


class GoogleSatellite:
    root = "https://tile.googleapis.com"

    def __init__(self, env_path):
        self.key = read_setting("GOOGLE_MAPS_API_KEY", env_path)
        # The key the review map's browser page uses for the Maps JavaScript API (Street View). Defaults to the
        # same key; GOOGLE_MAPS_BROWSER_API_KEY lets a separate, referrer-restricted key be used instead.
        # It reaches the page only when the preview is served, and is never written into a saved file.
        self.browser_key = read_setting("GOOGLE_MAPS_BROWSER_API_KEY", env_path) or self.key
        self.endpoint = "/api/google-satellite/" + token_urlsafe(24) if self.key else None
        # Share only the connection pool; each request owns its Session state.
        self.http_adapter = requests.adapters.HTTPAdapter(pool_connections=4, pool_maxsize=16)
        self.lock = Lock()
        self.session = None
        self.expiry = 0

    def _get(self, url, **kwargs):
        client = requests.Session()
        client.mount("https://", self.http_adapter)
        # Do not close the shared adapter when this short-lived Session is released.
        return client.get(url, **kwargs)

    def _params(self):
        with self.lock:
            if time() + 60 >= self.expiry:
                response = requests.post(
                    self.root + "/v1/createSession", params={"key": self.key},
                    json={"mapType": "satellite", "language": "en-US", "region": "US"},
                    timeout=15,
                )
                response.raise_for_status()
                result = response.json()
                self.session = result["session"]
                self.expiry = int(result["expiry"])
            return {"session": self.session, "key": self.key}

    def tile(self, zoom, x, y, *, include_headers=False):
        if not 0 <= zoom <= 20 or not (0 <= x < 2**zoom and 0 <= y < 2**zoom):
            raise ValueError("Invalid satellite tile coordinates.")
        response = self._get(
            f"{self.root}/v1/2dtiles/{zoom}/{x}/{y}", params=self._params(), timeout=15,
        )
        response.raise_for_status()
        content_type = response.headers.get("Content-Type", "").split(";")[0]
        if content_type not in {"image/jpeg", "image/png", "image/webp"}:
            raise ValueError("Unexpected satellite image format.")
        if include_headers:
            headers = {name: response.headers[name] for name in ("Cache-Control", "Age", "Expires", "ETag", "Last-Modified")
                       if name in response.headers}
            return response.content, content_type, headers
        return response.content, content_type

    def viewport(self, query):
        zoom = int(query["zoom"][0])
        limits = {"north": 90, "south": 90, "east": 180, "west": 180}
        bounds = {name: float(query[name][0]) for name in limits}
        if not 0 <= zoom <= 20 or any(
            not math.isfinite(value) or abs(value) > limits[name] for name, value in bounds.items()
        ) or bounds["north"] <= bounds["south"]:
            raise ValueError("Invalid satellite viewport.")
        response = self._get(
            self.root + "/tile/v1/viewport", params={**self._params(), **bounds, "zoom": zoom},
            timeout=15,
        )
        response.raise_for_status()
        copyright_text = response.json()["copyright"]
        if not isinstance(copyright_text, str) or not copyright_text.strip():
            raise ValueError("Satellite attribution unavailable.")
        return {"copyright": copyright_text}
