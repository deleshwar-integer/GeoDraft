"""Capture the Google Satellite view of a Stage 2 imagery window and compare it with the NAIP pixels.

The capture stitches the same Google tiles the zoomed map shows onto the yellow box's own north-up grid,
so both images cover one extent pixel for pixel. Comparison only: Google pixels stay in temporary memory,
never feed curb tracking, and never reach the corrected layout or DXF.
"""
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from math import atan2, cos, degrees, floor, hypot, radians

import cv2
import numpy as np
import requests
from pyproj import Transformer

from engine.imagery_reference.experiment import preview_grid, resample_patch

EARTH = 20037508.342789244          # Web Mercator half-circumference, metres
TILE = 256
MAX_TILES = 64
ZOOMS = (20, 19, 18)                # the map's native zoom first, then coarser imagery if absent
MAX_OFFSET_M = 8.0                  # larger shifts are ambiguity, not registration error
MIN_CONFIDENCE = .10                # phase-correlation peak below this is indistinguishable from noise
MIN_AGREEMENT = .35                 # edge correlation required once the measured offset is removed
MIN_GAIN = .08                      # removing a real offset must raise the edge correlation by this much
MIN_EDGE_PIXELS = 60
COMPASS = ("N", "NE", "E", "SE", "S", "SW", "W", "NW")
NOTE = ("Comparison only. Google pixels stay in temporary memory, never feed BOC detection, "
        "and are not written to the corrected layout or DXF.")


class GoogleCaptureError(ValueError):
    """A reason, safe to show the engineer, that the Google view could not be captured."""


def decode_tile(body):
    tile = cv2.imdecode(np.frombuffer(body, np.uint8), cv2.IMREAD_COLOR)
    if tile is None or tile.shape[:2] != (TILE, TILE):
        raise GoogleCaptureError("Google returned an unexpected satellite tile.")
    return tile[..., ::-1]


def stitch(fetch, grid, zoom):
    """Fetch the tiles covering the grid and resample them onto it. `fetch(zoom, x, y)` returns bytes."""
    scale = TILE * 2**zoom / (2*EARTH)               # mosaic pixels per Web Mercator metre
    left, right = (grid.west+EARTH)*scale, (grid.east+EARTH)*scale
    top, bottom = (EARTH-grid.north)*scale, (EARTH-grid.south)*scale
    first_x, last_x = floor(left/TILE), floor((right-1e-9)/TILE)
    first_y, last_y = floor(top/TILE), floor((bottom-1e-9)/TILE)
    if min(first_x, first_y) < 0 or max(last_x, last_y) >= 2**zoom:
        raise GoogleCaptureError("This imagery window lies outside the Google tile range.")
    jobs = [(x, y) for y in range(first_y, last_y+1) for x in range(first_x, last_x+1)]
    if len(jobs) > MAX_TILES:
        raise GoogleCaptureError(f"This window needs {len(jobs)} Google tiles, above the {MAX_TILES} limit.")
    with ThreadPoolExecutor(max_workers=4) as pool:
        bodies = list(pool.map(lambda job: fetch(zoom, *job), jobs))
    mosaic = np.zeros(((last_y-first_y+1)*TILE, (last_x-first_x+1)*TILE, 3), np.uint8)
    for (x, y), body in zip(jobs, bodies):
        row, column = (y-first_y)*TILE, (x-first_x)*TILE
        mosaic[row:row+TILE, column:column+TILE] = decode_tile(body)
    x, y = grid.centers()
    source_x = ((x+EARTH)*scale - first_x*TILE - .5).astype(np.float32)
    source_y = ((EARTH-y)*scale - first_y*TILE - .5).astype(np.float32)
    ratio = (grid.east-grid.west)/grid.columns*scale   # source pixels per output pixel
    if ratio > 1.5:
        mosaic = cv2.GaussianBlur(mosaic, (0, 0), ratio/2)
    rgb = cv2.remap(mosaic, np.tile(source_x, (grid.rows, 1)),
                    np.repeat(source_y[:, None], grid.columns, axis=1),
                    cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return rgb, {"zoom": zoom, "tiles": len(jobs), "mercator_m_per_px": 2*EARTH/(TILE*2**zoom)}


def capture(satellite, grid, geographic_bounds):
    """Stitch the Google view of the grid, trying coarser zooms where the finest has no imagery."""
    def fetch(zoom, x, y):
        return satellite.tile(zoom, x, y)[0]

    for zoom in ZOOMS:
        try:
            rgb, info = stitch(fetch, grid, zoom)
            break
        except requests.HTTPError as error:
            status = error.response.status_code if error.response is not None else None
            if status in (400, 404):
                continue
            raise GoogleCaptureError(
                f"Google satellite request failed (HTTP {status}). Check Map Tiles API access.") from error
        except requests.RequestException as error:
            raise GoogleCaptureError("Google satellite imagery is unavailable for this view.") from error
    else:
        raise GoogleCaptureError("Google has no satellite imagery for this window.")
    west, south, east, north = geographic_bounds
    query = {"zoom": [str(info["zoom"])], "north": [str(north)], "south": [str(south)],
             "east": [str(east)], "west": [str(west)]}
    try:
        info["copyright"] = satellite.viewport(query)["copyright"]
    except (requests.RequestException, ValueError, KeyError) as error:
        raise GoogleCaptureError("Google satellite attribution is unavailable.") from error
    return rgb, info


def luminance(rgb, reduce, valid, sigma):
    gray = cv2.GaussianBlur(cv2.cvtColor(reduce(rgb), cv2.COLOR_RGB2GRAY).astype(np.float32), (0, 0), sigma)
    low, middle, high = np.percentile(gray[valid], (10, 50, 90))
    return ((gray-middle) / max(high-low, 2.0)).astype(np.float32)


def gradient(image):
    return cv2.magnitude(cv2.Sobel(image, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(image, cv2.CV_32F, 0, 1, ksize=3))


def correlation(first, second, valid):
    x, y = first[valid] - first[valid].mean(), second[valid] - second[valid].mean()
    denominator = float(np.sqrt((x*x).sum() * (y*y).sum()))
    return float((x*y).sum()/denominator) if denominator > 1e-9 else 0.0


def edge_map(image, core):
    low, high = np.percentile(image[core], (2, 98))
    scaled = np.clip((image-low) * 255 / max(high-low, 1e-6), 0, 255).astype(np.uint8)
    strength = float(np.percentile(gradient(scaled)[core], 90))
    if strength < 1:
        return np.zeros(core.shape, bool)
    return (cv2.Canny(scaled, .5*strength, strength, L2gradient=True) > 0) & core


def nearby(edges, tolerance):
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2*tolerance+1, 2*tolerance+1))
    return cv2.dilate(edges.astype(np.uint8), kernel) > 0


def agreement(naip, google, tolerance):
    """How many edges of each source the other source also shows within the tolerance."""
    google_confirmed = float((google & nearby(naip, tolerance)).sum() / max(google.sum(), 1))
    naip_confirmed = float((naip & nearby(google, tolerance)).sum() / max(naip.sum(), 1))
    total = google_confirmed + naip_confirmed
    return {"naip_edges_in_google": naip_confirmed, "google_edges_in_naip": google_confirmed,
            "f1": 2*google_confirmed*naip_confirmed/total if total else 0.0}


def direction(east, north):
    return COMPASS[int(((degrees(atan2(east, north)) % 360) + 22.5) // 45) % 8]


def compare_pixels(naip_rgb, naip_valid, google_rgb, ground_size_m, gsd_m):
    """Measure how NAIP and Google disagree on one grid. Returns metrics and the edge-overlap image.

    `ground_size_m` is the grid's (east-west, north-south) extent in ground metres and `gsd_m` the NAIP
    native pixel size. Offsets are Google minus NAIP, positive east and north.
    """
    rows, columns = naip_valid.shape
    step = (ground_size_m[0]/columns + ground_size_m[1]/rows) / 2
    cell = max(1.0, gsd_m/step)                       # grid pixels per native NAIP pixel
    factor = max(1, round(cell/2))
    size = (max(24, columns//factor), max(24, rows//factor))

    def reduce(image):
        return image if image.shape[1::-1] == size else cv2.resize(image, size, interpolation=cv2.INTER_AREA)

    analysis = (ground_size_m[0]/size[0] + ground_size_m[1]/size[1]) / 2
    shared = reduce(naip_valid.astype(np.uint8)*255) >= 250
    shared = cv2.erode(shared.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    fraction = float(shared.mean())
    result = {"analysis_m_per_px": float(analysis), "shared_valid_fraction": fraction}
    if shared.sum() < 400:
        return {**result, "verdict": "inconclusive",
                "message": "Too little imagery is valid in both sources to compare."}, None

    sigma = max(.8, .5*cell/factor)
    naip, google = (luminance(rgb, reduce, shared, sigma) for rgb in (naip_rgb, google_rgb))
    window = np.outer(*(np.hanning(length) for length in shared.shape)).astype(np.float32)
    weight = window * cv2.GaussianBlur(shared.astype(np.float32), (0, 0), 4*sigma)

    def band(image):
        return ((image - cv2.GaussianBlur(image, (0, 0), 6*sigma)) * weight).astype(np.float64)

    (dx, dy), confidence = cv2.phaseCorrelate(band(naip), band(google))
    east, north = dx*analysis, -dy*analysis
    magnitude = hypot(east, north)
    aligned = cv2.warpAffine(google, np.float32([[1, 0, -dx], [0, 1, -dy]]), size,
                             flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    margin = max(2, round(1.5*sigma))
    core = cv2.erode(shared.astype(np.uint8), np.ones((2*margin+1, 2*margin+1), np.uint8)).astype(bool)
    if core.sum() < 200:
        core = shared
    tolerance_m = max(.30, .5*gsd_m)
    tolerance = max(1, round(tolerance_m/analysis))
    naip_edges, google_edges, aligned_edges = (edge_map(image, core) for image in (naip, google, aligned))
    raw = agreement(naip_edges, google_edges, tolerance)
    fitted = agreement(naip_edges, aligned_edges, tolerance)
    result.update(
        offset_m={"east": float(east), "north": float(north), "magnitude": float(magnitude),
                  "bearing": direction(east, north) if magnitude > 1e-6 else None},
        match_confidence=float(confidence),
        edge_correlation={"as_captured": correlation(gradient(naip), gradient(google), core),
                          "after_offset_removed": correlation(gradient(naip), gradient(aligned), core)},
        edge_agreement={"as_captured": raw, "after_offset_removed": fitted, "tolerance_m": float(tolerance_m)},
        edge_pixels={"naip": int(naip_edges.sum()), "google": int(google_edges.sum())},
    )
    before, after = (result["edge_correlation"][key] for key in ("as_captured", "after_offset_removed"))
    reason = None
    if min(naip_edges.sum(), google_edges.sum()) < MIN_EDGE_PIXELS:
        reason = (f"One source shows too few edges here (NAIP {int(naip_edges.sum())}, "
                  f"Google {int(google_edges.sum())}).")
    elif confidence < MIN_CONFIDENCE:
        reason = f"Too little matching structure to measure an offset reliably (match confidence {confidence:.2f})."
    elif after < MIN_AGREEMENT:
        reason = (f"The two images disagree even after alignment (edge correlation {after:.2f}). Season, "
                  "shadows or changed buildings may dominate this window.")
    elif magnitude > MAX_OFFSET_M:
        reason = (f"The measured {magnitude:.1f} m shift is larger than registration error explains, "
                  "so it is probably a false match.")
    elif magnitude > tolerance_m and after - before < MIN_GAIN:
        reason = "Removing the measured shift does not improve the agreement, so the offset is not supported."
    if reason:
        result.update(verdict="inconclusive", message=reason)
    elif magnitude <= tolerance_m:
        result.update(verdict="aligned", message=(
            f"NAIP and Google place features within {tolerance_m:.2f} m of each other here."))
    else:
        where = f"{magnitude:.2f} m {direction(east, north)} of NAIP"
        result.update(verdict="offset" if magnitude <= 3 else "large_offset", message=(
            f"Google features sit {where}. Either source may be mis-registered. A BOC shift measured from "
            "NAIP carries that difference until survey control decides which one is right."))

    def paint(mask):
        return cv2.resize(mask.astype(np.uint8), (columns, rows), interpolation=cv2.INTER_NEAREST) > 0

    near_google, near_naip = nearby(google_edges, tolerance), nearby(naip_edges, tolerance)
    canvas = np.zeros((rows, columns, 3), np.uint8)
    gray = cv2.cvtColor(naip_rgb, cv2.COLOR_RGB2GRAY)
    canvas[...] = (gray[..., None]*.30).astype(np.uint8)
    canvas[~naip_valid] = 0
    for mask, color in ((naip_edges & ~near_google, (255, 255, 0)), (google_edges & ~near_naip, (0, 140, 255)),
                        ((naip_edges & near_google) | (google_edges & near_naip), (255, 255, 255))):
        canvas[paint(cv2.dilate(mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0)] = color
    return result, canvas


def data_uri(bgr):
    """Encode a BGR array as a PNG data URI."""
    okay, encoded = cv2.imencode(".png", bgr)
    if not okay:
        raise GoogleCaptureError("The comparison image could not be encoded.")
    return "data:image/png;base64," + b64encode(encoded.tobytes()).decode("ascii")


def compare_window(patch, satellite, max_dimension=620):
    """Capture Google for the patch's yellow box and compare it pixel by pixel with the patch."""
    if patch.metadata["permissions"].get("visualization") is not True:
        raise GoogleCaptureError("Display is unavailable for this window.")
    bounds = patch.metadata["geographic_bounds"]
    grid = preview_grid(bounds, max_dimension)
    if grid is None:
        raise GoogleCaptureError("This imagery window has no usable extent.")
    naip_rgb, naip_valid = resample_patch(patch, grid)
    if not naip_valid.any():
        raise GoogleCaptureError("The processing imagery has no valid pixels in this window.")
    google_rgb, info = capture(satellite, grid, bounds)
    latitude = Transformer.from_crs(3857, 4326, always_xy=True).transform(
        (grid.west+grid.east)/2, (grid.south+grid.north)/2)[1]
    scale = cos(radians(latitude))                     # Web Mercator metres to ground metres
    metrics, overlay = compare_pixels(
        naip_rgb, naip_valid, google_rgb,
        ((grid.east-grid.west)*scale, (grid.north-grid.south)*scale), patch.gsd_m)
    return {
        "window": patch.id, "geographic_bounds": list(bounds),
        "naip": {"source": patch.metadata.get("source"), "acquisition_date": patch.metadata.get("acquisition_date"),
                 "gsd_m": float(patch.gsd_m)},
        "google": {"zoom": info["zoom"], "tiles": info["tiles"], "copyright": info["copyright"],
                   "ground_m_per_px": info["mercator_m_per_px"]*scale,
                   "image": data_uri(google_rgb[..., ::-1])},
        "edge_overlay": data_uri(overlay) if overlay is not None else None,
        "comparison": metrics, "note": NOTE,
    }
