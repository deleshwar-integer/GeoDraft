"""Acquire bounded public-domain USGS NAIP orthophoto windows."""
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from math import ceil, floor, isfinite
from time import sleep

import cv2
import numpy as np
from pyproj import CRS, Transformer
import requests
from rasterio.errors import RasterioError
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from shapely.geometry import box
from shapely.ops import unary_union

from engine.road_detail.providers import NAIP_AREA

SERVICE = "https://imagery.nationalmap.gov/arcgis/rest/services/USGSNAIPImagery/ImageServer"
SOURCE = "USGS National Map / USDA NAIP"
OUTSIDE = "Automatic USGS NAIP imagery covers the contiguous U.S. Upload a permitted GeoTIFF for this area."
UNAVAILABLE = "Could not retrieve USGS NAIP imagery. Retry or upload a permitted GeoTIFF."
TIMEOUT = (5, 15)
MAX_RESPONSE = 4 * 1024 * 1024
TRANSIENT_STATUS = {429, 500, 502, 503, 504}


@dataclass(frozen=True)
class Window:
    data: bytes | None = None
    capture_date: str | None = None
    native_gsd_m: float | None = None
    raster_name: str | None = None
    error: str | None = None


def request_image_service(operation, params, *, stream=False):
    for attempt in range(2):
        response = None
        try:
            response = requests.get(SERVICE + operation, params=params, timeout=TIMEOUT, stream=stream)
            response.raise_for_status()
            return response
        except (requests.ConnectionError, requests.Timeout, requests.HTTPError) as error:
            if response is not None:
                response.close()
            if attempt or (isinstance(error, requests.HTTPError)
                           and error.response.status_code not in TRANSIENT_STATUS):
                raise
            sleep(.4)


def export_image(bounds, epsg, size, image_format, **extra):
    params = {"f": "image", "bbox": ",".join(map(str, bounds)), "bboxSR": epsg, "imageSR": epsg,
              "size": ",".join(map(str, size)), "format": image_format,
              "adjustAspectRatio": "false", "interpolation": "RSP_NearestNeighbor",
              "bandIds": "0,1,2", **extra}
    with request_image_service("/exportImage", params, stream=True) as response:
        data = bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            if len(data) > MAX_RESPONSE:
                raise ValueError("The NAIP image response exceeds the supported size.")
    return bytes(data)


def overview(boundary):
    if not NAIP_AREA.intersects(boundary):
        raise ValueError(OUTSIDE)
    if not NAIP_AREA.covers(boundary.envelope):
        raise ValueError("This DA extends beyond the automatic NAIP coverage area.")
    mercator = Transformer.from_crs(4326, 3857, always_xy=True)
    west, south, east, north = mercator.transform_bounds(*boundary.bounds)
    scale = max(east - west, north - south) / 768
    bounds = (west, south, east, north)
    size = (max(1, ceil((east-west)/scale)), max(1, ceil((north-south)/scale)))
    try:
        data = export_image(bounds, 3857, size, "png32", transparent="true")
        pixels = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_UNCHANGED)
        if (pixels is None or pixels.shape[:2] != (size[1], size[0])
                or not np.any(pixels[..., :3] > 5)
                or (pixels.ndim == 3 and pixels.shape[2] == 4 and not pixels[..., 3].any())):
            raise ValueError("No valid NAIP overview pixels for this boundary.")
    except (requests.RequestException, ValueError, cv2.error) as error:
        raise ValueError(UNAVAILABLE) from error
    min_lon, min_lat, max_lon, max_lat = boundary.bounds
    return {"source": SOURCE, "image_url": "data:image/png;base64," + b64encode(data).decode("ascii"),
            "leaflet_bounds": [[min_lat, min_lon], [max_lat, max_lon]]}


def capture_for(x, y, epsg, max_gsd):
    with request_image_service("/identify", {
        "f": "json", "geometry": json.dumps({"x": x, "y": y, "spatialReference": {"wkid": epsg}}),
        "geometryType": "esriGeometryPoint", "returnGeometry": "false", "returnCatalogItems": "true",
    }) as response:
        body = response.json()
    if body.get("error"):
        raise ValueError(UNAVAILABLE)
    items = (body.get("catalogItems") or {}).get("features", [])
    usable = []
    for item in items:
        attrs = item["attributes"]
        gsd = attrs.get("resolution_value")
        if (isinstance(gsd, (int, float)) and isfinite(gsd) and .1 <= gsd <= max_gsd
                and str(attrs.get("resolution_units", "")).casefold() in {"meter", "metre"}
                and attrs.get("OBJECTID") is not None and attrs.get("Category") == 1):
            usable.append(attrs)
    if not usable:
        raise ValueError(f"No catalogued NAIP capture at {max_gsd:.2f} m/px or finer covers this junction.")
    return max(usable, key=lambda item: (item.get("Year") or 0, item.get("acquisition_date") or 0,
                                         -item["resolution_value"]))


def download_window(bounds, epsg, max_gsd, *, max_side=512):
    x0, y0, x1, y1 = bounds
    try:
        capture = capture_for((x0 + x1)/2, (y0 + y1)/2, epsg, max_gsd)
        gsd = capture["resolution_value"]
        west, south, east, north = floor(x0/gsd), floor(y0/gsd), ceil(x1/gsd), ceil(y1/gsd)
        size = (east - west, north - south)
        if min(size) <= 0 or max(size) > max_side:
            raise ValueError("The requested native imagery window is too large.")
        data = export_image((west*gsd, south*gsd, east*gsd, north*gsd), epsg, size, "tiff",
                            mosaicRule=json.dumps({"mosaicMethod": "esriMosaicLockRaster",
                                                  "lockRasterIds": [capture["OBJECTID"]]}))
        with MemoryFile(data) as memory, memory.open() as tile:
            if (tile.driver != "GTiff" or not tile.crs or tile.crs.to_epsg() != epsg
                    or (tile.width, tile.height) != size or tile.count < 3
                    or not tile.transform.almost_equals(from_origin(west*gsd, north*gsd, gsd, gsd),
                                                        precision=1e-5)):
                raise ValueError("USGS NAIP returned an unexpected image grid.")
        date = capture.get("acquisition_date")
        date = datetime.fromtimestamp(date/1000, timezone.utc).date().isoformat() if date else None
        return Window(data, date, gsd, capture.get("raster_name") or capture.get("Name"))
    except ValueError as error:
        return Window(error=str(error))
    except (requests.RequestException, RasterioError, TypeError, KeyError, OverflowError):
        return Window(error=UNAVAILABLE)


def acquire_windows(context, config):
    """Select a capture for each junction and reuse its crop for all eligible corners there."""
    crs, geographic, _, _, _, candidates, _ = context
    junctions = {}
    for candidate in candidates.values():
        junctions.setdefault(candidate.junction_id, []).append(candidate)
    if not junctions:
        return {}
    epsg = CRS.from_user_input(crs).to_epsg()
    windows, tasks = {}, {}
    for junction_id, corners in junctions.items():
        bounds = unary_union([corner.original_line for corner in corners]).buffer(
            config.search_buffer_m + 2 * config.max_gsd_m).bounds
        geographic_bounds = geographic.transform_bounds(*bounds)
        if not NAIP_AREA.covers(box(*geographic_bounds)):
            windows[junction_id] = Window(error=OUTSIDE)
        elif epsg is None:
            windows[junction_id] = Window(error="Automatic imagery requires an EPSG engineering CRS. Upload a permitted GeoTIFF.")
        else:
            tasks[junction_id] = bounds
    with ThreadPoolExecutor(max_workers=4) as pool:
        pending = {key: pool.submit(download_window, bounds, epsg, config.max_gsd_m)
                   for key, bounds in tasks.items()}
        windows.update({key: job.result() for key, job in pending.items()})
    return windows
