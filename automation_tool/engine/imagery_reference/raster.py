"""Authorized native raster sources and coordinate-preserving local windows."""
from contextlib import contextmanager
import json
import os
from math import hypot, isfinite
from pathlib import Path

import numpy as np
from pyproj import CRS, Transformer
import rasterio
from rasterio.io import MemoryFile
from shapely.geometry import box

from engine.curve_refinement.automatic_imagery import SERVICE, Window, download_window
from engine.road_detail.imagery import affine_xy, read_area
from engine.road_detail.providers import NAIP_AREA

PUBLIC_PERMISSIONS = {"acquisition": True, "visualization": True, "processing": True,
                      "derivatives": True, "persistent_cache": False}


def grid_cells(boundary, to_geo, size=100, overlap=8):
    west, south, east, north = boundary.bounds
    x0, y0 = np.floor(np.array([west, south]) / size).astype(int)
    x1, y1 = np.ceil(np.array([east, north]) / size).astype(int)
    if (x1-x0)*(y1-y0) > 6000:
        raise ValueError("Use smaller DA zones for imagery reference processing.")
    cells = []
    for x in range(x0, x1):
        for y in range(y0, y1):
            cell = box(x*size, y*size, (x+1)*size, (y+1)*size)
            if cell.intersects(boundary):
                bounds = cell.buffer(overlap, cap_style="square").bounds
                cells.append({"id": f"{x}_{y}", "projected_bounds": bounds,
                              "geographic_bounds": to_geo.transform_bounds(*bounds),
                              "overlap_m": overlap})
    return cells


def geo_metadata(dataset, metric, supplied):
    if dataset.driver != "GTiff" or not dataset.crs or dataset.transform.is_identity:
        raise ValueError("Provide a georeferenced orthophoto GeoTIFF.")
    if dataset.count < 3 or set(dataset.dtypes[:3]) != {"uint8"}:
        raise ValueError("Use an 8-bit RGB source.")
    grid = Transformer.from_crs(dataset.crs, metric, always_xy=True)
    middle = (dataset.width/2, dataset.height/2)
    x, y = grid.transform(*affine_xy(dataset.transform, *middle), errcheck=True)
    neighbours = [grid.transform(*affine_xy(dataset.transform, middle[0]+dc, middle[1]+dr),
                                  errcheck=True) for dc, dr in ((1, 0), (0, 1))]
    gsds = [hypot(xx-x, yy-y) for xx, yy in neighbours]
    tags = dataset.tags()
    controls = supplied.get("ground_controls", [])
    residuals = []
    signed_residuals = []
    to_metric = Transformer.from_crs(4326, metric, always_xy=True)
    if len(controls) > 50:
        raise ValueError("Provide at most 50 independent imagery check points.")
    for check in controls:
        pixel = check["pixel_col_row"]
        position = check["lon_lat"]
        if (len(pixel) != 2 or len(position) != 2 or any(not isfinite(float(v)) for v in [*pixel, *position])
                or not (0 <= pixel[0] < dataset.width and 0 <= pixel[1] < dataset.height)):
            raise ValueError("Ground control requires a pixel center inside the source and its surveyed lon/lat.")
        image_xy = grid.transform(*affine_xy(dataset.transform, pixel[0]+.5, pixel[1]+.5), errcheck=True)
        known_xy = to_metric.transform(*position, errcheck=True)
        dx, dy = image_xy[0]-known_xy[0], image_xy[1]-known_xy[1]
        residuals.append(hypot(dx, dy))
        signed_residuals.append((dx, dy))
    rmse = float(np.sqrt(np.mean(np.square(residuals)))) if residuals else None
    if rmse is not None and rmse > float(supplied.get("registration_tolerance_m", .30)):
        raise ValueError("Independent control residual exceeds the configured imagery registration tolerance.")
    return {
        "native_gsd_m": gsds, "raster_crs": dataset.crs.to_string(),
        "affine": list(dataset.transform)[:6], "source_shape": [dataset.height, dataset.width],
        "acquisition_date": supplied.get("acquisition_date") or tags.get("ACQUISITION_DATE") or tags.get("acquisition_date"),
        "declared_accuracy_m": supplied.get("positional_accuracy_m"),
        "independent_controls": len(residuals),
        "control_rmse_m": rmse,
        "control_median_xy_m": (np.median(signed_residuals, axis=0).tolist() if signed_residuals else None),
        "source_nodata": dataset.nodata if dataset.nodata is None or isfinite(dataset.nodata) else "NaN",
        "geographic_bounds": Transformer.from_crs(dataset.crs, 4326, always_xy=True)
                             .transform_bounds(*dataset.bounds),
    }


class RasterSource:
    """Local authorized GeoTIFF, or public NAIP fetched at the requested native window."""

    def __init__(self, raster=None, supplied=None):
        self.raster = raster
        self.supplied = supplied or {}
        self.kind = self.supplied.get("kind", "user_geotiff") if raster else "naip"
        self.label = self.supplied.get("label", "Authorized GeoTIFF") if raster else "USGS National Map / USDA NAIP"
        self.permissions = (self.supplied.get("permissions", {}) if raster else PUBLIC_PERMISSIONS)
        if raster and (self.kind not in {"user_geotiff", "county", "state", "commercial", "nearmap"}
                       or any(self.permissions.get(key) is not True for key in ("acquisition", "processing", "derivatives"))):
            raise ValueError("Select an authorized orthophoto and confirm processing and derivative geometry rights.")
        if raster and self.permissions.get("persistent_cache"):
            raise ValueError("This Workbench session keeps imagery in temporary memory only.")

    @contextmanager
    def local_open(self):
        if isinstance(self.raster, bytes):
            with MemoryFile(self.raster, ext=".tif") as memory:
                yield memory.name
        else:
            yield self.raster

    def describe(self, metric):
        info = {"source": self.label, "kind": self.kind, "permissions": self.permissions.copy()}
        if self.raster:
            with self.local_open() as path, rasterio.open(path) as raster:
                info.update(geo_metadata(raster, metric, self.supplied))
        return info

    def read(self, bounds_metric, metric, to_geo, identifier):
        bounds = to_geo.transform_bounds(*bounds_metric)

        def read_native(path, metadata):
            spectral = {"nir_band": self.supplied.get("nir_band")}
            rgb, valid, affine, crs, pixel = read_area(path, bounds, metric, spectral=spectral)
            required = np.count_nonzero(valid) / valid.size
            info = {**metadata, "id": identifier, "projected_bounds": list(bounds_metric),
                    "geographic_bounds": bounds, "raster_crs": str(crs), "affine": list(affine)[:6],
                    "native_gsd_m": list(pixel), "shape": list(valid.shape), "valid_pixel_fraction": float(required),
                    "nir_band": spectral["nir_band"], "_native_ndvi": spectral.get("ndvi"),
                    "quality": "usable_native_coverage" if required >= .7 else "partial_native_coverage"}
            return rgb, valid, affine, crs, max(pixel), info

        if self.raster:
            with self.local_open() as path, rasterio.open(path) as dataset:
                info = geo_metadata(dataset, metric, self.supplied)
                return read_native(path, {**info, "source": self.label, "permissions": self.permissions})
        epsg = CRS.from_user_input(metric).to_epsg()
        if epsg is None or not NAIP_AREA.covers(box(*bounds)):
            raise ValueError("This window requires an authorized local GeoTIFF.")
        window = download_window(bounds_metric, epsg, .65, max_side=900)
        if window.error:
            raise ValueError(window.error)
        with MemoryFile(window.data, ext=".tif") as memory:
            return read_native(memory.name, {"source": self.label, "service": SERVICE,
                                              "capture": window.raster_name, "acquisition_date": window.capture_date,
                                              "source_nodata": None, "permissions": self.permissions})


def ranked_sources(sources, metric, bounds):
    """Prefer suitable local sources by coverage, GSD, independent accuracy and date."""
    usable = []
    query = box(*bounds)
    for source in sources:
        info = source.describe(metric)
        covered = (query.intersection(box(*info["geographic_bounds"])).area / query.area
                   if "geographic_bounds" in info else float(NAIP_AREA.covers(query)))
        if covered:
            resolution = max(info.get("native_gsd_m", (.65,)))
            accuracy = info.get("control_rmse_m")
            if accuracy is None:
                accuracy = info.get("declared_accuracy_m")
            date = (info.get("acquisition_date") or "").replace("-", "")[:8]
            rank = (covered >= .98, -resolution, -(accuracy if accuracy is not None else float("inf")),
                    date, covered, source.raster is not None)
            usable.append((rank, source, {**info, "da_coverage_fraction": covered}))
    if not usable:
        raise ValueError("No authorized raster source covers this DA.")
    return [(source, info) for _, source, info in sorted(usable, key=lambda entry: entry[0], reverse=True)]


def configured_sources():
    """Operator-controlled local catalog for county, state or licensed aerial GeoTIFFs."""
    configured = os.environ.get("GIS_ORTHOPHOTO_CATALOG")
    if not configured:
        return []
    catalog = Path(configured).resolve(strict=True)
    entries = json.loads(catalog.read_bytes())
    if not isinstance(entries, list) or len(entries) > 40:
        raise ValueError("The orthophoto catalog must contain an array of at most 40 declared sources.")
    sources = []
    for entry in entries:
        path = (catalog.parent / entry["path"]).resolve(strict=True)
        if not path.is_file() or path.suffix.casefold() not in {".tif", ".tiff"}:
            raise ValueError("Catalog sources must be existing georeferenced TIFF files.")
        sources.append(RasterSource(path, entry))
    return sources


class RasterStack:
    """Use each authorized source at native resolution and select it independently per window."""

    def __init__(self, sources, metric, bounds):
        self.sources = list(sources)
        choices = ranked_sources(self.sources, metric, bounds)
        self.primary, self.info = choices[0]
        self.available = [info for _, info in choices]

    def read(self, bounds_metric, metric, to_geo, identifier):
        bounds = to_geo.transform_bounds(*bounds_metric)
        reasons = []
        for source, _ in ranked_sources(self.sources, metric, bounds):
            try:
                return source.read(bounds_metric, metric, to_geo, identifier)
            except (ValueError, OSError, rasterio.errors.RasterioError) as error:
                reasons.append(str(error))
        raise ValueError(reasons[0] if reasons else "No authorized native raster covers this window.")


def reference_acquirer(stack):
    """Adapt the same native source selection to the existing junction ARC fitter."""
    def acquire(context, config):
        metric, geographic, _, _, _, candidates, _ = context
        result = {}
        for candidate in candidates.values():
            bounds = candidate.original_line.buffer(config.search_buffer_m + .75).bounds
            try:
                rgb, valid, affine, crs, gsd, source = stack.read(
                    bounds, metric, geographic, "junction-" + candidate.id)
                with MemoryFile() as container:
                    with container.open(driver="GTiff", width=rgb.shape[2], height=rgb.shape[1],
                                        count=3, crs=crs, transform=affine, dtype="uint8") as raster:
                        raster.write(rgb)
                        raster.write_mask(valid.astype("uint8")*255)
                    container.seek(0)
                    result[candidate.junction_id, candidate.id] = Window(
                        container.read(), source.get("acquisition_date"), gsd,
                        source.get("capture") or source["source"])
            except (ValueError, OSError, rasterio.errors.RasterioError) as error:
                result[candidate.junction_id, candidate.id] = Window(error=str(error))
        return result
    return acquire
