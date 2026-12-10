"""Public NAIP discovery and native orthophoto acquisition for Stage 2."""
from contextlib import ExitStack
from dataclasses import dataclass
from datetime import date
from math import ceil, floor, isfinite
from urllib.parse import urlsplit

import numpy as np
from pyproj import Transformer
import rasterio
from rasterio.features import geometry_window
from rasterio.windows import Window, intersect, intersection
import requests
from shapely import transform, union_all
from shapely.geometry import box, mapping, shape

from engine.road_detail.imagery import MAX_PIXELS, affine_xy

STAC_URL = "https://planetarycomputer.microsoft.com/api/stac/v1/collections/naip/items"
SIGN_URL = "https://planetarycomputer.microsoft.com/api/sas/v1/sign"
NAIP_AREA = box(-125, 24, -66, 50)
TIMEOUT = (5, 15)


@dataclass(frozen=True)
class Candidate:
    capture_date: str
    native_gsd_m: float | None
    items: tuple
    footprint: object


def _storage_url(url):
    host = urlsplit(url).hostname or ""
    return url.startswith("https://") and host.endswith(".blob.core.windows.net")


class NaipProvider:
    def discover(self, boundary):
        if not NAIP_AREA.intersects(boundary):
            return []
        groups = {}
        for component in getattr(boundary, "geoms", (boundary,)):
            url = STAC_URL
            parameters = {"bbox": ",".join(map(str, component.bounds)), "limit": 100}
            for _ in range(5):
                response = requests.get(url, params=parameters, timeout=TIMEOUT)
                response.raise_for_status()
                page = response.json()
                for item in page["features"]:
                    properties = item["properties"]
                    asset = item.get("assets", {}).get("image", {}).get("href", "")
                    if not _storage_url(asset):
                        continue
                    footprint = shape(item["geometry"])
                    if not footprint.intersects(component) or footprint.intersection(component).area <= 0:
                        continue
                    capture = date.fromisoformat(properties["datetime"][:10]).isoformat()
                    gsd = properties.get("gsd")
                    if not isinstance(gsd, (float, int)) or not isfinite(gsd) or gsd <= 0:
                        gsd = None
                    else:
                        gsd = round(gsd, 6)
                    crs = properties.get("proj:code") or properties.get("proj:epsg")
                    crs = str(crs).removeprefix("EPSG:") if crs is not None else None
                    groups.setdefault((capture, gsd, crs), {})[item["id"]] = (asset, footprint)
                url = next((link["href"] for link in page["links"] if link["rel"] == "next"), None)
                if not url or urlsplit(url).netloc != urlsplit(STAC_URL).netloc or not url.startswith("https://"):
                    break
                parameters = None
        return sorted(
            (Candidate(capture, gsd, tuple(sorted(items.items())),
                       union_all([value[1] for value in items.values()]))
             for (capture, gsd, _), items in groups.items()),
            key=lambda item: (item.capture_date, item.footprint.intersection(boundary).area,
                              -(item.native_gsd_m or float("inf"))),
            reverse=True,
        )

    def acquire(self, candidate, area, destination):
        with ExitStack() as stack:
            stack.enter_context(rasterio.Env(GDAL_HTTP_TIMEOUT="20", GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"))
            sources, ids = [], []
            for item_id, (asset, footprint) in candidate.items:
                if not footprint.intersects(area):
                    continue
                response = requests.get(SIGN_URL, params={"href": asset}, timeout=TIMEOUT)
                response.raise_for_status()
                signed = response.json()["href"]
                if not _storage_url(signed) or urlsplit(signed)._replace(query="") != urlsplit(asset):
                    raise ValueError("The NAIP download URL did not match its catalog asset.")
                sources.append(stack.enter_context(rasterio.open(signed)))
                ids.append(item_id)
            if not sources:
                raise ValueError("The selected NAIP capture has no overlapping raster.")
            source = sources[0]
            validation = [_source_info(item, dataset) for item, dataset in zip(ids, sources)]
            area_native = _project(area, source.crs)
            if len(sources) == 1:
                data, affine = _read_window(source, area_native)
            else:
                data, affine = _mosaic(sources, area_native)
            _write(destination, data, affine, source)
        return validation


def import_geotiff(path, area, destination):
    with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"), rasterio.open(path) as source:
        info = _source_info("uploaded-geotiff", source)
        data, affine = _read_window(source, _project(area, source.crs))
        _write(destination, data, affine, source)
        return [info]


def _source_info(identifier, source):
    if (source.driver != "GTiff" or not source.crs or source.transform.is_identity
            or not all(isfinite(value) for value in tuple(source.transform)[:6])
            or abs(source.transform.determinant) == 0):
        raise ValueError("Use a GeoTIFF with a declared CRS and usable affine transform.")
    if not 1 <= source.count <= 8 or any(dtype != "uint8" for dtype in source.dtypes):
        raise ValueError("Stage 2 accepts 8-bit orthophotos with up to eight bands.")
    return {
        "id": identifier, "crs": source.crs.to_string(), "affine": list(source.transform)[:6],
        "width": source.width, "height": source.height, "bands": source.count,
        "band_interpretation": [band.name for band in source.colorinterp],
        "bounds": list(source.bounds), "format": source.driver,
    }


def _project(area, crs):
    return transform(area, Transformer.from_crs(4326, crs, always_xy=True).transform, interleaved=False)


def _validate_size(width, height):
    if width < 1 or height < 1 or width * height > MAX_PIXELS:
        raise ValueError("Use a smaller Stage 1 DA to stay within the Stage 2 raster size limit.")


def _read_window(source, area):
    window = geometry_window(source, [mapping(area)])
    _validate_size(window.width, window.height)
    return source.read(window=window, masked=True), source.window_transform(window)


def _mosaic(sources, area):
    first = sources[0]
    affine = first.transform
    for source in sources:
        column, row = affine_xy(~affine, source.transform.c, source.transform.f)
        if (source.crs != first.crs or source.count != first.count
                or source.colorinterp != first.colorinterp
                or not (source.transform.a > 0 > source.transform.e)
                or not np.allclose((source.transform.a, source.transform.b, source.transform.d, source.transform.e),
                                   (affine.a, 0, 0, affine.e), rtol=0, atol=1e-8)
                or not np.allclose((column, row), (round(column), round(row)), rtol=0, atol=1e-6)):
            # Preserve the source grids and let the caller try another capture.
            raise ValueError("The selected tiles use incompatible grids for a native mosaic.")
    west, south, east, north = area.bounds
    left, top = affine_xy(~affine, west, north)
    right, bottom = affine_xy(~affine, east, south)
    window = Window(floor(left), floor(top), ceil(right) - floor(left), ceil(bottom) - floor(top))
    _validate_size(window.width, window.height)
    result = np.ma.masked_all((first.count, int(window.height), int(window.width)), dtype=first.dtypes[0])
    for source in sources:
        column, row = affine_xy(~affine, source.transform.c, source.transform.f)
        source_window = Window(round(column), round(row), source.width, source.height)
        if not intersect(window, source_window):
            continue
        overlap = intersection(window, source_window)
        local = Window(overlap.col_off - source_window.col_off, overlap.row_off - source_window.row_off,
                       overlap.width, overlap.height)
        source_data = source.read(window=local, masked=True)
        relative = Window(overlap.col_off - window.col_off, overlap.row_off - window.row_off,
                          overlap.width, overlap.height)
        rows, columns = relative.toslices()
        target = result[:, rows, columns]
        valid = np.all(target.mask, axis=0) & ~np.any(np.ma.getmaskarray(source_data), axis=0)
        target[:, valid] = source_data[:, valid]
    return result, first.window_transform(window)


def _write(path, data, affine, source):
    # A dataset mask preserves coverage while allowing zero-valued pixels.
    valid = ~np.any(np.ma.getmaskarray(data), axis=0)
    with rasterio.Env(GDAL_TIFF_INTERNAL_MASK=True), rasterio.open(
        path, "w", driver="GTiff", width=data.shape[2], height=data.shape[1],
        count=source.count, dtype=source.dtypes[0], crs=source.crs, transform=affine,
        compress="deflate", tiled=True,
    ) as target:
        target.colorinterp = source.colorinterp
        target.write(data.filled(0))
        target.write_mask(valid.astype("uint8") * 255)
