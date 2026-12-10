"""Stage 2 (road-edge review) routes: start a job, optionally with an imported GeoTIFF, and read its results."""
from shutil import copyfileobj
import re

from engine.road_detail.webjob import MAX_IMPORT_BYTES


def handle_post(handler):
    stage_two = re.fullmatch(r"/api/runs/([0-9a-f]{32})/(stage-2|detail)", handler.path)
    if stage_two:
        try:
            size = int(handler.headers.get("Content-Length", "0"))
            if not 0 <= size <= MAX_IMPORT_BYTES:
                handler.send_json(413, {"error": "Upload a GeoTIFF of 64 MiB or less."})
                return True
            imported = None
            if size:
                permission = handler.headers.get("X-Imagery-Permission")
                if handler.headers.get_content_type() != "image/tiff" or permission not in {"compare", "analyze"}:
                    handler.send_json(415, {"error": "Provide a GeoTIFF and confirm permission to store and compare it."})
                    return True
                image = handler.rfile.read(size)
                if len(image) != size or image[:4] not in (
                    bytes((73, 73, 42, 0)), bytes((77, 77, 0, 42)),
                    bytes((73, 73, 43, 0)), bytes((77, 77, 0, 43)),
                ):
                    handler.send_json(422, {"error": "The upload does not contain a complete TIFF."})
                    return True
                imported = (image, permission == "analyze")
            handler.server.start_stage_two(stage_two[1], imported)
        except ValueError as exc:
            handler.send_json(409, {"error": str(exc)})
        except OSError:
            handler.log_error("Could not start Stage 2 for %s", stage_two[1])
            handler.send_json(500, {"error": "Could not start Stage 2."})
        else:
            handler.send_json(202, {"status": "started"})
        return True
    return False


def handle_get(handler):
    stage_two = re.fullmatch(r"/api/runs/([0-9a-f]{32})/(stage-2|detail)(?:/([a-z0-9_.]+))?", handler.path)
    if stage_two:
        with handler.server.lock:
            job = handler.server.stage_two_jobs.get(stage_two[1])
        artifact = stage_two[3]
        if job and artifact is None:
            handler.send_json(200, job.status())
            return True
        file = job.artifact(artifact) if job else None
        if file is not None:
            path, content_type = file
            with path.open("rb") as stream:
                handler.send_response(200)
                handler.send_header("Content-Type", content_type)
                handler.send_header("Content-Length", str(path.stat().st_size))
                handler.send_header("Cache-Control", "no-store")
                handler.send_header("X-Content-Type-Options", "nosniff")
                handler.end_headers()
                copyfileobj(stream, handler.wfile)
            return True
        handler.send_json(404, {"error": "Stage 2 result not found."})
        return True
    return False
