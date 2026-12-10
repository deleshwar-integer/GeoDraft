"""The workbench page and the stylesheet and scripts it loads from web/css and web/js."""
import re
from urllib.parse import urlsplit

from app import config

ASSET_TYPES = {"css": "text/css; charset=utf-8", "js": "text/javascript; charset=utf-8"}
# One flat file name per folder: no separators or dots, so a request cannot leave web/css or web/js.
ASSET = re.compile(r"/(css|js)/([A-Za-z0-9_-]+)\.(css|js)")


def handle(handler):
    path = urlsplit(handler.path).path
    if path == "/":
        handler.send_data(200, (config.WEB / "index.html").read_bytes(), "text/html; charset=utf-8")
        return True
    match = ASSET.fullmatch(path)
    if match and match[1] == match[3]:
        asset = config.WEB / match[1] / f"{match[2]}.{match[3]}"
        if asset.is_file():
            handler.send_data(200, asset.read_bytes(), ASSET_TYPES[match[1]])
            return True
    return False
