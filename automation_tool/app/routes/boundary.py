"""Boundary routes: uploaded-file conversion, and resolving the boundary a run or preview uses."""
import base64
import binascii
import json

from engine.boundary.core import BoundaryError
from engine.boundary.upload import MAX_UPLOAD, convert_boundary


def convert_upload(handler, data: dict) -> None:
    filename = data.get("filename")
    mime = data.get("mime", "")
    encoded = data.get("content_base64")
    if (not isinstance(filename, str) or not filename or len(filename) > 255
            or not isinstance(mime, str) or not isinstance(encoded, str)):
        raise BoundaryError("invalid_upload", "Supply a file name, media type and base64 file contents.", 400)
    if len(encoded) > 4 * ((MAX_UPLOAD + 2) // 3):
        raise BoundaryError("upload_too_large", "Upload a file of 5 MiB or less.", 413)
    try:
        content = base64.b64decode(encoded, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise BoundaryError("invalid_upload", "File contents are not valid base64.", 400) from exc
    conversion = convert_boundary(content, filename, mime, data.get("reference"))
    conversion_id = handler.server.remember_conversion(conversion)
    handler.send_json(200, {**conversion.as_response(), "conversion_id": conversion_id})


def boundary_for_run(handler, data: dict, *, require_approval=True) -> str:
    conversion_id = data.get("conversion_id")
    boundary = data.get("boundary")
    if conversion_id is not None:
        if not isinstance(conversion_id, str) or boundary is not None:
            raise BoundaryError("invalid_request", "Select one boundary for extraction.", 400)
        with handler.server.lock:
            conversion = handler.server.conversions.get(conversion_id)
        if conversion is None:
            raise BoundaryError("unknown_conversion", "Boundary preview expired. Preview the file again.", 404)
        if require_approval and conversion.status == "requires_review" and data.get("approved") is not True:
            raise BoundaryError("approval_required", "Review and approve the image boundary before extraction.", 409)
        return json.dumps(conversion.geojson)
    if boundary is None:
        raise BoundaryError("missing_boundary", "Draw or upload the project DA.", 422)
    if isinstance(boundary, dict):
        boundary = json.dumps(boundary)
    if not isinstance(boundary, str) or not boundary.strip():
        raise BoundaryError("invalid_geojson", "Select a nonempty GeoJSON boundary.")
    # A legacy text upload may contain image bytes decoded with replacement.
    if boundary.startswith(("\\ufffd\\ufffd\\ufffd", "\\ufffdPNG\\r\\n\\x1a\\n")):
        raise BoundaryError("missing_geographic_reference", "A JPG or PNG image requires geographic reference coordinates. Use the boundary preview upload.")
    return json.dumps(convert_boundary(boundary.encode("utf-8")).geojson)
