"""Request-body parsing and failure responses shared by the JSON routes."""
import json
import logging

from app import config
from engine.boundary.core import BoundaryError


def read_json_object(handler):
    """Read the request body as one JSON object, or raise the error the caller reports."""
    size = int(handler.headers.get("Content-Length", "0"))
    if not 0 < size <= config.MAX_REQUEST:
        raise BoundaryError("request_size", "Request must be between 1 byte and 8 MiB.", 413)
    data = json.loads(handler.rfile.read(size))
    if not isinstance(data, dict):
        raise BoundaryError("invalid_request", "Expected a JSON object.", 400)
    return data


def send_failure(handler, error, *, log, message):
    """Answer a failed JSON request. Call from an ``except`` block so the log keeps the traceback."""
    if isinstance(error, BoundaryError):
        handler.send_json(error.http_status, {"success": False, "status": "failed",
                                              "code": error.code, "error": str(error)})
    elif isinstance(error, (ValueError, UnicodeError, RecursionError)):
        handler.send_json(400, {"success": False, "status": "failed",
                                "code": "invalid_request", "error": "Expected a valid JSON request."})
    else:
        logging.exception(log)
        handler.send_json(500, {"success": False, "status": "failed", "code": "processing_error",
                                "error": message})
