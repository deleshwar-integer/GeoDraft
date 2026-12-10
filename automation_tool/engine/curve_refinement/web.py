"""Local Workbench transport for refinement and engineer review."""
import json
import re
from urllib.parse import parse_qs, unquote
from uuid import uuid4

import cv2
import ezdxf
import numpy as np
from rasterio.errors import RasterioError
from rasterio.io import MemoryFile
from rasterio.transform import array_bounds
from rasterio.warp import calculate_default_transform, reproject, transform_bounds
from shapely.ops import unary_union

from engine.boundary.core import parse_geojson
from engine.curve_refinement.automatic_imagery import SOURCE, acquire_windows, overview
from engine.curve_refinement.review import export_approved, review_context, review_radius, run_fingerprint
from engine.curve_refinement.service import Config, refine

ROUTE = re.compile(
    r"/api/runs/([a-f0-9]{32})/curve-refinement"
    r"(?:/([a-f0-9]{32})(?:/(edit|export|BOC_[0-9]+\.png))?)?")
MAX_TIFF_BYTES = 64 * 1024 * 1024
TIFF_MAGIC = {b"II*\x00", b"MM\x00*", b"II+\x00", b"MM\x00+"}


def save_preview(directory, candidate, patch, record):
    rgb = patch.rgb
    height, width = rgb.shape[1:]
    target, cols, rows = calculate_default_transform(
        patch.metadata["raster_crs"], 3857, width, height,
        *array_bounds(height, width, patch.affine), dst_width=250, dst_height=250,
    )
    rgba = np.zeros((4, rows, cols), dtype=np.uint8)
    reproject(np.concatenate((rgb, (patch.valid * 255).astype(np.uint8)[None])),
              rgba, src_crs=patch.metadata["raster_crs"], src_transform=patch.affine,
              dst_crs="EPSG:3857", dst_transform=target)
    success, png = cv2.imencode(".png", np.moveaxis(rgba[[2, 1, 0, 3]], 0, -1))
    if success:
        name = f"{candidate.id}.png"
        (directory / name).write_bytes(png.tobytes())
        west, south, east, north = transform_bounds(3857, 4326, *array_bounds(rows, cols, target))
        record["image_preview"] = {"file": name, "leaflet_bounds": [[south, west], [north, east]]}


def read_body(handler, maximum):
    length = int(handler.headers.get("Content-Length", "0"))
    if not 0 <= length <= maximum:
        raise ValueError("Request exceeds the supported file size.")
    data = handler.rfile.read(length)
    if len(data) != length:
        raise ValueError("Incomplete curve refinement request.")
    return data


def preview_boundary(handler):
    if handler.command != "POST":
        handler.send_json(405, {"error": "Use POST to request a DA imagery preview."})
        return
    try:
        if handler.headers.get_content_type() != "application/json":
            raise ValueError("Submit a GeoJSON DA boundary.")
        zones = parse_geojson(read_body(handler, 512 * 1024))
        handler.send_json(200, overview(unary_union([zone.polygon for zone in zones])))
    except (ValueError, OSError, TypeError) as error:
        handler.send_json(422, {"error": str(error)})


def dispatch(handler, runs, output, url):
    run_id, batch, action = ROUTE.fullmatch(url.path).groups()
    run = runs / run_id
    has_run = (run / "report.json").is_file() and (run / "da_drafting.dxf").is_file()
    if not has_run:
        handler.send_json(404, {"error": "Completed drafting run not found."})
        return
    try:
        if handler.command == "POST" and not batch:
            query = parse_qs(url.query)
            active = query.get("active", ["0"])[0] == "1"
            config = Config(search_buffer_m=float(query.get("buffer", ["4"])[0]), active_contour=active)
            automatic = query.get("imagery", [""])[0] == "auto"
            image = read_body(handler, MAX_TIFF_BYTES)
            if automatic and image:
                raise ValueError("Choose automatic imagery or an uploaded GeoTIFF.")
            if image and (handler.headers.get_content_type() != "image/tiff"
                          or handler.headers.get("X-Imagery-Permission") != "analyze"
                          or image[:4] not in TIFF_MAGIC):
                raise ValueError("Provide a GeoTIFF and confirm permission to derive geometry from it.")
            source = unquote(handler.headers.get("X-Imagery-Source", ""))[:200] or "Engineer-supplied GeoTIFF"
            fingerprint = run_fingerprint(run)
            batch = uuid4().hex
            directory = output / run_id / batch
            directory.mkdir(parents=True, exist_ok=False)

            def preview(candidate, patch, record):
                save_preview(directory, candidate, patch, record)

            review = json.loads((run / "report.json").read_bytes()).get("imagery_reference_review")
            export_preview = None if review else preview
            reference_batch = None
            if review and not image and automatic:
                with handler.server.imagery_reference_lock:
                    reference_batch = handler.server.imagery_reference_batches.get(review["batch_id"])
            if image:
                with MemoryFile(image, ext=".tif") as raster:
                    report = refine(run, raster.name, config, source=source, export_patches=export_preview)
            elif reference_batch:
                from engine.imagery_reference.raster import reference_acquirer

                report = refine(run, None, config, source=reference_batch.source_info["source"],
                                acquire=reference_acquirer(reference_batch.source))
            elif automatic and review and review["source"]["kind"] != "naip":
                raise ValueError("Reload the original authorized GeoTIFF for this reviewed alignment.")
            elif automatic:
                report = refine(run, None, config, source=SOURCE, export_patches=export_preview,
                                acquire=acquire_windows)
            else:
                report = refine(run, None, config)
            if fingerprint != run_fingerprint(run):
                raise ValueError("The saved base run changed while processing.")
            report.update(base_run_fingerprint=fingerprint, batch_id=batch)
            data = json.dumps(report, allow_nan=False).encode()
            temporary = directory / "report.tmp"
            temporary.write_bytes(data)
            temporary.replace(directory / "report.json")
            handler.send_data(201, data, "application/json")
            return

        if not batch:
            handler.send_json(404, {"error": "Curve refinement review not found."})
            return
        directory = output / run_id / batch
        report = json.loads((directory / "report.json").read_bytes())
        if handler.command == "GET" and action is None:
            handler.send_json(200, report)
        elif handler.command == "GET" and action.endswith(".png"):
            handler.send_data(200, (directory / action).read_bytes(), "image/png")
        elif handler.command == "POST" and action in {"edit", "export"}:
            if handler.headers.get_content_type() != "application/json":
                raise ValueError("Supply a JSON review request.")
            data = json.loads(read_body(handler, 128 * 1024))
            if action == "edit":
                record = next((record for record in report["curves"]
                               if record["curve_id"] == data.get("curve_id")), None)
                if record is None:
                    raise ValueError("Curve is unavailable in this refinement review.")
                context, config = review_context(run, report)
                _, metrics = review_radius(context, config, record, data.get("radius_m"))
                handler.send_json(200, metrics)
            else:
                drawing = export_approved(run, report, data)
                handler.send_data(200, drawing, "application/dxf", "da_drafting_image_curves.dxf")
        else:
            handler.send_json(404, {"error": "Unknown curve refinement action."})
    except FileNotFoundError:
        handler.send_json(404, {"error": "Curve refinement review or drawing not found."})
    except (ValueError, TypeError, KeyError, AttributeError) as error:
        handler.send_json(422, {"error": str(error)})
    except (OSError, RasterioError, ezdxf.DXFError):
        handler.log_error("Could not process curve refinement for %s", run_id)
        handler.send_json(422, {"error": "Could not process the orthophoto or saved drawing."})
