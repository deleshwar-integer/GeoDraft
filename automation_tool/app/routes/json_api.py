"""JSON POST endpoints: the body is parsed once, then one function answers each endpoint."""
from app.payload import read_json_object, send_failure
from app.routes import boundary, crs, parcels, plats, roads, runs

ENDPOINTS = {
    "/api/parcels/preview": parcels.preview,
    "/api/parcels/preview/start": parcels.start_preview,
    "/api/runs": runs.prepare,
    "/api/boundary/convert": boundary.convert_upload,
    "/api/crs": crs.preview,
    "/api/crs/search": crs.search,
    "/api/crs/suggest": crs.suggest,
    "/api/roads/measure-width": roads.measure_width,
    "/api/roads/preview-curves": roads.preview_curves,
    "/api/plats/preview-curve": plats.preview_curve,
}


def handle(handler):
    endpoint = ENDPOINTS.get(handler.path)
    if endpoint is None:
        return False
    if handler.headers.get_content_type() != "application/json":
        handler.send_json(415, {"error": "Expected JSON."})
        return True
    try:
        request = endpoint(handler, read_json_object(handler))
    except Exception as error:
        send_failure(handler, error, log="Could not process the boundary request",
                     message="Boundary processing failed. Check the server log.")
        return True
    # Only /api/runs returns a request. Starting it is outside the try: its errors have their own replies.
    if request is not None:
        runs.start(handler, request)
    return True
