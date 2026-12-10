"""Serve the Stage 2 BOC review tools for a completed drafting run."""
from base64 import b64encode
from contextlib import contextmanager
import json
import re

import cv2
import numpy as np
from pyproj import Transformer
import rasterio
from rasterio.enums import ColorInterp
from rasterio.errors import RasterioError
from rasterio.io import MemoryFile
from rasterio.transform import from_bounds
from rasterio.vrt import WarpedVRT
from rasterio.warp import transform_bounds
from shapely.geometry import box, mapping, shape
from shapely.ops import unary_union

from engine.boc.alignment import alignments, axes_by_road, placed
from engine.boc.auto_shift import detect_road_shifts
from engine.curve_refinement.web import MAX_TIFF_BYTES, TIFF_MAGIC, read_body

ROUTE = re.compile(r"/api/runs/([a-f0-9]{32})/boc-alignment(?:/(imagery|preview|apply|auto))?")


def read_run(folder):
    def read(name):
        return json.loads((folder / name).read_bytes())

    report = read("report.json")
    return {"crs": report["metric_crs"], "alignment": report.get("boc_alignment"),
            "boundary": read("boundary.geojson"), "centerlines": read("plat_boc_centerlines.geojson"),
            "edges": read("plat_boc_edges.geojson")}


def fit_controls(data, controls):
    features = data["centerlines"]["features"]
    centerlines = [{"road": feature["properties"]["road"], "geometry": shape(feature["geometry"])}
                   for feature in features]
    edges = [{"road": feature["properties"]["road"], "geometry": shape(feature["geometry"])}
             for feature in data["edges"]["features"]
             if feature["properties"].get("position_status") != "reviewed_with_controls"]
    return alignments(axes_by_road(centerlines, data["crs"]), axes_by_road(edges, data["crs"]),
                      controls, data["crs"])


def alignment_preview(data, controls):
    adjustments = fit_controls(data, controls)
    project = Transformer.from_crs(4326, data["crs"], always_xy=True).transform
    geographic = Transformer.from_crs(data["crs"], 4326, always_xy=True).transform
    features = []
    for collection in ("edges", "centerlines"):
        for feature in data[collection]["features"]:
            name = feature["properties"]["road"]
            if name in adjustments and feature["properties"].get("position_status") != "reviewed_with_controls":
                geometry = placed(shape(feature["geometry"]), adjustments[name], project, geographic)
                features.append({"type": "Feature", "geometry": mapping(geometry),
                                 "properties": {"road": name, "kind": collection}})
    return {"geometry": {"type": "FeatureCollection", "features": features},
            "measurements": {name: adjustment.describe() for name, adjustment in adjustments.items()}}


@contextmanager
def open_overlay_source(image):
    if isinstance(image, bytes):
        with MemoryFile(image, ext=".tif") as memory, memory.open() as source:
            yield source
    else:
        with rasterio.open(image) as source:
            yield source


def permitted_overlay(image, boundary):
    with open_overlay_source(image) as source:
        if (source.driver != "GTiff" or not source.crs or source.transform.is_identity
                or source.count < 3 or any(dtype != "uint8" for dtype in source.dtypes[:3])):
            raise ValueError("Use a georeferenced 8-bit RGB GeoTIFF.")
        area = unary_union([shape(feature["geometry"]) for feature in boundary["features"]])
        crop = box(*transform_bounds(4326, 3857, *area.bounds)).intersection(
            box(*transform_bounds(source.crs, 3857, *source.bounds)))
        if crop.is_empty or not crop.area:
            raise ValueError("This orthophoto does not overlap the drafting area.")
        west, south, east, north = crop.bounds
        scale = min(2200 / (east-west), 2200 / (north-south))
        cols, rows = max(1, round((east-west)*scale)), max(1, round((north-south)*scale))
        affine = from_bounds(west, south, east, north, cols, rows)
        with WarpedVRT(source, crs=3857, transform=affine, width=cols, height=rows,
                       add_alpha=ColorInterp.alpha not in source.colorinterp) as warped:
            rgba = np.concatenate((warped.read([3, 2, 1]), warped.dataset_mask()[None]), axis=0)
        if not rgba[3].any():
            raise ValueError("The orthophoto has no valid pixels in the drafting area.")
    success, png = cv2.imencode(".png", np.moveaxis(rgba, 0, -1))
    if not success:
        raise ValueError("The orthophoto preview could not be created.")
    a, b, c, d = transform_bounds(3857, 4326, west, south, east, north)
    return {"image_url": "data:image/png;base64," + b64encode(png.tobytes()).decode("ascii"),
            "leaflet_bounds": [[b, a], [d, c]]}


def read_imagery(handler):
    image = read_body(handler, MAX_TIFF_BYTES)
    if (image and (handler.headers.get_content_type() != "image/tiff" or image[:4] not in TIFF_MAGIC
                   or handler.headers.get("X-Imagery-Permission") != "analyze")):
        raise ValueError("Choose a GeoTIFF that permits tracing and derived geometry.")
    return image


def dispatch(handler, runs, match):
    run_id, action = match.groups()
    try:
        data = read_run(runs / run_id)
        if handler.command == "GET" and action is None:
            handler.send_json(200, data)
            return
        if handler.command != "POST" or action is None:
            handler.send_json(405, {"error": "Choose a Stage 2 BOC action."})
            return
        if action == "imagery":
            image = read_imagery(handler)
            if not image:
                raise ValueError("Choose a georeferenced RGB GeoTIFF.")
            handler.send_json(200, permitted_overlay(image, data["boundary"]))
            return
        if data["alignment"]:
            raise ValueError("Open the original drafting run to revise Stage 2 controls.")
        if action == "auto":
            image = read_imagery(handler)
            if image:
                with MemoryFile(image, ext=".tif") as raster:
                    detection = detect_road_shifts(data, raster.name)
            else:
                detection = detect_road_shifts(data, None)
            shifts = {name: record["shift_xy_m"] for name, record in detection["roads"].items()
                      if record["status"] == "shifted"}
            variant = handler.server.start_boc_alignment(run_id, shifts=shifts, detection=detection) if shifts else None
            handler.send_json(202 if variant else 200, {"id": variant, "detection": detection})
            return
        if handler.headers.get_content_type() != "application/json":
            raise ValueError("Submit JSON alignment controls.")
        controls = json.loads(read_body(handler, 128 * 1024))
        if action == "preview":
            handler.send_json(200, alignment_preview(data, controls))
        else:
            fit_controls(data, controls)
            outcome = handler.server.start_boc_alignment(run_id, controls)
            handler.send_json(202, {"id": outcome})
    except FileNotFoundError:
        handler.send_json(404, {"error": "This run has no saved plat-derived BOC layer."})
    except (ValueError, TypeError, KeyError) as error:
        handler.send_json(422, {"error": str(error)})
    except (OSError, RasterioError):
        handler.send_json(422, {"error": "Could not open the saved draft or orthophoto."})
