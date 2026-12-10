"""Acquire and read georeferenced aerial imagery for the standalone review."""
from math import ceil, hypot
from pathlib import Path
import re
from urllib.parse import urlsplit

import numpy as np
from pyproj import CRS, Transformer
import rasterio
from rasterio.enums import ColorInterp
from rasterio.windows import Window
from rasterio.warp import calculate_default_transform, reproject, transform_bounds
import requests

CATALOG_URL = "https://www.arcgis.com/sharing/rest/search"
MAX_PIXELS = 12_000_000


def discover_services(bounds):
    """Find potential orthophotos for the current DA without a regional fallback."""
    response = requests.get(CATALOG_URL, params={
        "q": 'type:"Image Service" AND title:(orthoimagery OR orthophoto OR orthophotography OR orthomosaic)',
        "bbox": ",".join(map(str, bounds)), "f": "json", "num": 50,
    }, timeout=(5, 12))
    response.raise_for_status()
    candidates = {}
    for item in response.json().get("results", []):
        url = item.get("url")
        title = item.get("title", "").casefold()
        if not isinstance(url, str) or re.search(
                r"infrared|ndvi|hillshade|\bcir\b|false.color|black.and.white|\bgrayscale\b", title
        ):
            continue
        parsed = urlsplit(url)
        host = parsed.hostname or ""
        if (parsed.scheme != "https" or not host.endswith((".arcgis.com", ".gov"))
                or parsed.username or parsed.query or parsed.fragment or parsed.port is not None
                or not parsed.path.rstrip("/").endswith("/ImageServer")):
            continue
        extent = item.get("extent")
        try:
            (west, south), (east, north) = extent
        except (TypeError, ValueError):
            continue
        if not (-180 <= west <= bounds[0] and bounds[2] <= east <= 180
                and -90 <= south <= bounds[1] and bounds[3] <= north <= 90):
            continue
        area = (east - west) * (north - south)
        if east - west > 180 or north - south > 90:
            continue
        years = [int(year) for year in re.findall(r"(?<!\d)(?:19|20)\d{2}(?!\d)", title)]
        recency = 9999 if "latest" in title else max(years, default=0)
        candidates[url.rstrip("/")] = (-recency, area)
    return sorted(candidates, key=candidates.get)[:5]


def affine_xy(affine, x, y):
    """Apply a corner-based affine transform to scalars or arrays."""
    return affine.a * x + affine.b * y + affine.c, affine.d * x + affine.e * y + affine.f


def fetch_geotiff(service, wgs84_bounds, destination, *, max_gsd_m=None):
    url = urlsplit(service)
    if (url.scheme != "https" or not url.hostname or url.query or url.fragment
            or url.username or not url.path.rstrip("/").endswith("/ImageServer")):
        raise ValueError("Enter an HTTPS ArcGIS ImageServer URL without credentials or query parameters.")
    service = service.rstrip("/")
    response = requests.get(service, params={"f": "json"}, timeout=(5, 12), allow_redirects=False)
    response.raise_for_status()
    info = response.json()
    reference = info.get("spatialReference", {})
    code = reference.get("latestWkid") or reference.get("wkid")
    if not code:
        raise ValueError("Imagery service did not declare its native CRS.")
    source_crs = CRS.from_user_input(f"EPSG:{code}")
    if not source_crs.is_projected:
        raise ValueError("Use a projected orthophoto service or a local GeoTIFF.")
    dx, dy = abs(float(info["pixelSizeX"])), abs(float(info["pixelSizeY"]))
    if not (np.isfinite([dx, dy]).all() and dx > 0 and dy > 0):
        raise ValueError("Imagery service did not declare a usable native pixel size.")
    if info.get("allowAnalysis") is False:
        raise ValueError("The imagery service does not allow analysis.")
    if max_gsd_m is not None and any(
            size * axis.unit_conversion_factor > max_gsd_m
            for size, axis in zip((dx, dy), source_crs.axis_info[:2])
    ):
        raise ValueError("The source resolution is too coarse for Phase 2.")
    west, south, east, north = transform_bounds(4326, source_crs, *wgs84_bounds)
    width, height = ceil((east - west) / dx), ceil((north - south) / dy)
    if (width < 1 or height < 1 or width * height > MAX_PIXELS
            or width > info.get("maxImageWidth", 4096) or height > info.get("maxImageHeight", 4096)):
        raise ValueError("The area is too large for one native-resolution raster. Use a smaller review extent.")
    params = {
        "f": "image", "format": "tiff", "bboxSR": code, "imageSR": code,
        "bbox": f"{west},{north - height * dy},{west + width * dx},{north}",
        "size": f"{width},{height}", "adjustAspectRatio": "false",
        "interpolation": "RSP_NearestNeighbor",
    }
    band_names = [str(name).strip().lower() for name in info.get("bandNames", [])]
    if all(color in band_names for color in ("red", "green", "blue")):
        params["bandIds"] = ",".join(str(band_names.index(color)) for color in ("red", "green", "blue"))
    elif info.get("bandCount", 0) > 3:
        params["bandIds"] = "0,1,2"
    with requests.get(service + "/exportImage", params=params, timeout=(5, 20), stream=True, allow_redirects=False) as response:
        response.raise_for_status()
        total = 0
        with destination.open("wb") as stream:
            for chunk in response.iter_content(256 * 1024):
                total += len(chunk)
                if total > MAX_PIXELS * 8:
                    raise ValueError("Imagery response exceeds the supported raster size.")
                stream.write(chunk)

    return {"service": service, "attribution": info.get("copyrightText", ""),
            "native_pixel_size_source_units": [dx, dy]}


def validate_pixels(image, valid, *, color_required=False):
    """Reject advertised coverage that contains missing or unusable image pixels."""
    stride = max(1, int((valid.size / 65_536) ** 0.5))
    pixels = image[:, ::stride, ::stride][:, valid[::stride, ::stride]]
    if pixels.size == 0 or np.count_nonzero(pixels.max(axis=0) > 5) < pixels.shape[1] * 0.8:
        raise ValueError("The imagery source returned empty or mostly black pixels for the DA.")
    if color_required and np.mean(np.ptp(pixels, axis=0) >= 4) < 0.01:
        raise ValueError("The imagery source did not return usable natural-color pixels for the DA.")


def read_area(path, bounds_wgs84, metric_crs, *, color_required=False, spectral=None):
    with rasterio.open(path) as dataset:
        if dataset.driver != "GTiff" or not dataset.crs or dataset.transform.is_identity:
            raise ValueError("Use a GeoTIFF with a defined CRS and affine transform.")
        west, south, east, north = transform_bounds(4326, dataset.crs, *bounds_wgs84)
        inverse = ~dataset.transform
        pixels = [affine_xy(inverse, x, y) for x in (west, east) for y in (south, north)]
        columns, rows = np.array(pixels).T
        c0, r0 = max(0, int(np.floor(min(columns)))), max(0, int(np.floor(min(rows))))
        c1, r1 = min(dataset.width, ceil(max(columns))), min(dataset.height, ceil(max(rows)))
        width, height = c1 - c0, r1 - r0
        if width <= 0 or height <= 0:
            raise ValueError("The imagery does not overlap the review area.")
        if width * height > MAX_PIXELS:
            raise ValueError("The review raster is too large. Specify a smaller extent.")
        window = Window(c0, r0, width, height)
        rgb_bands = (ColorInterp.red, ColorInterp.green, ColorInterp.blue)
        if all(band in dataset.colorinterp for band in rgb_bands):
            bands = [dataset.colorinterp.index(band) + 1 for band in rgb_bands]
        elif dataset.count >= 3 and ColorInterp.alpha not in dataset.colorinterp[:3]:
            bands = [1, 2, 3]
        elif dataset.count in (1, 2):
            bands = [1, 1, 1]
        else:
            raise ValueError("Use RGB or grayscale orthophotography.")
        image = dataset.read(bands, window=window)
        if image.dtype != np.uint8:
            raise ValueError("This pilot accepts 8-bit orthophotography.")
        valid = np.all(dataset.read_masks(bands, window=window) > 0, axis=0)
        validate_pixels(image, valid, color_required=color_required)
        if spectral is not None:
            declared = spectral.get("nir_band")
            labels = {"nir", "near infrared", "near-infrared", "near_infrared"}
            identified = [i for i, (interpretation, description) in
                          enumerate(zip(dataset.colorinterp, dataset.descriptions), 1)
                          if interpretation.name.lower() in labels or (description or "").strip().lower() in labels]
            band = declared if declared is not None else identified[0] if len(identified) == 1 else None
            spectral["nir_band"] = None
            if (type(band) is int and 1 <= band <= dataset.count and band not in bands
                    and dataset.dtypes[band-1] == "uint8" and dataset.colorinterp[band-1] != ColorInterp.alpha):
                nir = dataset.read(band, window=window).astype(np.float32)
                red = image[0].astype(np.float32)
                denominator = nir + red
                usable = valid & (dataset.read_masks(band, window=window) > 0) & (denominator > 0)
                ndvi = np.full(valid.shape, np.nan, dtype=np.float32)
                np.divide(nir-red, denominator, where=usable, out=ndvi)
                spectral.update(nir_band=band, ndvi=ndvi)
        affine = dataset.window_transform(window)
        raster_crs = dataset.crs
    to_metric = Transformer.from_crs(raster_crs, metric_crs, always_xy=True)
    col, row = width / 2, height / 2
    x0, y0 = to_metric.transform(*affine_xy(affine, col, row), errcheck=True)
    pixel_m = [hypot(x - x0, y - y0) for x, y in (
        to_metric.transform(*affine_xy(affine, col + 1, row), errcheck=True),
        to_metric.transform(*affine_xy(affine, col, row + 1), errcheck=True),
    )]
    if not np.isfinite(pixel_m).all() or min(pixel_m) <= 0:
        raise ValueError("Imagery pixel size could not be calculated in metres.")
    return image, valid, affine, raster_crs, pixel_m


def load_map_overlay(path):
    """Project a saved orthophoto to Leaflet's grid, retaining source-level detail."""
    with rasterio.open(path) as source:
        target, width, height = calculate_default_transform(
            source.crs, 3857, source.width, source.height, *source.bounds,
        )
        if width * height > MAX_PIXELS * 2:
            raise ValueError("The imagery is too large to display in the review map.")
        rgba = np.zeros((4, height, width), dtype=np.uint8)
        rgb = source.read((1, 2, 3))
        alpha = source.dataset_mask()
        validate_pixels(rgb, alpha > 0, color_required=True)
        data = np.vstack((rgb, alpha[None]))
        reproject(data, rgba, src_transform=source.transform, src_crs=source.crs,
                  dst_transform=target, dst_crs=3857)
    west, south, east, north = transform_bounds(
        3857, 4326, *rasterio.transform.array_bounds(height, width, target),
    )
    return rgba.transpose(1, 2, 0), [[south, west], [north, east]]


def save_raster(path: Path, rgb, valid, affine, crs):
    with rasterio.open(path, "w", driver="GTiff", height=rgb.shape[1], width=rgb.shape[2],
                       count=3, dtype="uint8", crs=crs, transform=affine,
                       photometric="RGB", compress="deflate") as dataset:
        dataset.write(rgb)
        dataset.write_mask(valid.astype(np.uint8) * 255)
