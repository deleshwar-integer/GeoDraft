"""Plat survey routes: upload and its progress, saved outputs, and the manual curve preview."""
import re

from app import config
from engine.boundary.core import BoundaryError, is_lonlat
from engine.plat.curve_map import manual_curve_preview
from engine.plat.geometry import UNIT_METRES, positive
from engine.plat.web import MAX_PLAT_UPLOAD, plat_artifact, run_plat_upload


def upload(handler):
    origin = handler.headers.get("Origin")
    if origin and origin != "http://" + handler.headers["Host"]:
        handler.send_json(403, {"error": "Open the workbench from its local address."})
        return
    if handler.headers.get_content_type() != "multipart/form-data":
        handler.send_json(415, {"error": "Choose files using the plat upload form."})
        return
    try:
        size = int(handler.headers.get("Content-Length", "0"))
    except ValueError:
        size = 0
    if not 0 < size <= MAX_PLAT_UPLOAD:
        handler.send_json(413, {"error": "Plat uploads must total 32 MiB or less."})
        return
    upload_id = handler.headers.get("X-Plat-Upload-Id")
    if upload_id is not None and not re.fullmatch(r"[a-f0-9]{32}", upload_id):
        handler.send_json(400, {"error": "Invalid upload progress ID."})
        return
    if not handler.server.plat_lock.acquire(blocking=False):
        handler.send_json(409, {"error": "A plat upload is already processing."})
        return
    def progress(stage, **details):
        if upload_id:
            handler.server.update_plat_progress(upload_id, stage, **details)

    try:
        progress("receiving")
        body = handler.rfile.read(size)
        if len(body) != size:
            raise ValueError("The upload did not finish. Please try again.")
        result = run_plat_upload(handler.headers["Content-Type"], body, config.PLAT_RUNS, progress=progress)
    except (ValueError, KeyError, TypeError) as error:
        progress("failed")
        handler.send_json(422, {"error": f"Check the uploaded files: {error}"})
    except Exception as error:
        progress("failed")
        handler.log_error("Plat upload failed: %s", error)
        handler.send_json(422, {"error": "Could not read the GeoPackage or write the result. See the local server log."})
    else:
        progress("complete")
        handler.send_json(201, result)
    finally:
        handler.server.plat_lock.release()


def handle_post(handler):
    if handler.path == "/api/plats/upload":
        upload(handler)
        return True
    return False


def handle_get(handler):
    if handler.path == "/api/plats/status":
        # "field_only" tells the page this server accepts a GeoPackage without plat PDFs.
        handler.send_json(200, {"available": True, "readers": ["ocr", "claude"], "progress": True,
                                "field_only": True})
        return True
    match = re.fullmatch(r"/api/plats/progress/([a-f0-9]{32})", handler.path)
    if match:
        progress = handler.server.get_plat_progress(match[1])
        handler.send_json(200, progress or {"stage": "waiting"})
        return True
    if handler.path.startswith("/plat-runs/"):
        artifact = plat_artifact(config.PLAT_RUNS, handler.path)
        if artifact is None:
            handler.send_json(404, {"error": "Plat output not found."})
        else:
            path, content_type = artifact
            handler.send_data(200, path.read_bytes(), content_type)
        return True
    return False


def preview_curve(handler, data):
    points, unit = data.get("points"), data.get("unit")
    if (not isinstance(points, list) or len(points) != 3 or not all(map(is_lonlat, points))
            or not isinstance(unit, str) or unit not in UNIT_METRES):
        raise BoundaryError("invalid_curve", "Supply three map points and a radius unit.", 400)
    try:
        radius = positive(data.get("radius"))
        preview = manual_curve_preview(points, radius, unit)
    except (ValueError, TypeError) as error:
        raise BoundaryError("invalid_curve", str(error), 400) from error
    handler.send_json(200, preview)
