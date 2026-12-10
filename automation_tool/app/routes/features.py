"""Feature routes that need the optional imagery packages: curve refinement, imagery reference,
BOC alignment and the Stage 2 comparison. Each feature module is imported on first use."""
import re
from urllib.parse import parse_qs, urlsplit

from app import config


def curve_refinement(handler):
    # Keep SciPy and Rasterio optional for ordinary drafting runs.
    url = urlsplit(handler.path)
    overview_request = url.path == "/api/curve-imagery/preview"
    if not overview_request and not re.fullmatch(r"/api/runs/[a-f0-9]{32}/curve-refinement(?:/.*)?", url.path):
        return False
    try:
        from engine.curve_refinement.web import ROUTE, dispatch, preview_boundary
    except ImportError:
        handler.send_json(503, {"error": "Install requirements-curve-refinement.txt to use this POC."})
        return True
    if overview_request:
        preview_boundary(handler)
    elif ROUTE.fullmatch(url.path):
        dispatch(handler, config.RUNS, config.CURVE_RUNS, url)
    else:
        handler.send_json(404, {"error": "Unknown curve refinement endpoint."})
    return True


def stage_comparison(handler):
    path = urlsplit(handler.path).path
    match = re.fullmatch(r"/api/runs/([a-f0-9]{32})/stage-2-comparison"
                         r"(?:/([a-f0-9]{32})/(comparison\.geojson|comparison\.dxf|report\.json|image\.jpg|reference\.geojson|stations\.json|station\.png|review\.json|approved\.dxf|window\.jpg|field\.json|footprint\.png|google-compare\.json))?", path)
    if not match:
        return False
    try:
        from engine.imagery_reference.automatic import dispatch

        dispatch(handler, config.RUNS, config.REFERENCE_RUNS, match)
    except ImportError:
        handler.send_json(503, {"error": "Stage 2 imagery dependencies are unavailable. Install requirements-curve-refinement.txt."})
    except (OSError, KeyError, ValueError):
        handler.log_error("Could not read the saved Stage 2 comparison.")
        handler.send_json(422, {"error": "Could not read the saved Stage 2 comparison."})
    return True


def imagery_reference(handler):
    url = urlsplit(handler.path)
    discover = url.path == "/api/imagery-reference/preflight"
    if not discover and (not url.path.startswith("/api/runs/") or "/imagery-reference" not in url.path):
        return False
    try:
        from engine.imagery_reference.web import ROUTE, dispatch, preflight
    except ImportError:
        handler.send_json(503, {"error": "Install requirements-curve-refinement.txt for imagery reference processing."})
        return True
    if discover:
        preflight(handler)
        return True
    match = ROUTE.fullmatch(url.path)
    if match:
        dispatch(handler, config.RUNS, config.REFERENCE_RUNS, match, parse_qs(url.query))
    else:
        handler.send_json(404, {"error": "Unknown imagery reference endpoint."})
    return True


def boc_alignment(handler):
    if not handler.path.startswith("/api/runs/") or "/boc-alignment" not in handler.path:
        return False
    try:
        from engine.boc.web import ROUTE, dispatch
    except ImportError:
        handler.send_json(503, {"error": "Install requirements-curve-refinement.txt to use BOC alignment."})
        return True
    match = ROUTE.fullmatch(urlsplit(handler.path).path)
    if match:
        dispatch(handler, config.RUNS, match)
    else:
        handler.send_json(404, {"error": "Unknown Stage 2 BOC alignment endpoint."})
    return True


def handle(handler):
    return (stage_comparison(handler) or imagery_reference(handler)
            or boc_alignment(handler) or curve_refinement(handler))
