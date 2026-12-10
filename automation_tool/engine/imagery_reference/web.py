"""Review the staged imagery-reference workflow from the existing local Workbench."""
from base64 import b64encode
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
import json
from math import isfinite
import re
from threading import Lock
from urllib.parse import unquote
from uuid import uuid4

import cv2
import numpy as np
from pyproj import Transformer
from rasterio.errors import RasterioError
from shapely.geometry import shape

from engine.boc.web import permitted_overlay, read_run
from engine.boundary.core import boundary_frame, parse_geojson
from engine.cad.crs import metric_crs
from engine.curve_refinement.automatic_imagery import overview
from engine.curve_refinement.review import run_fingerprint
from engine.curve_refinement.web import MAX_TIFF_BYTES, TIFF_MAGIC, read_body
from engine.imagery_reference.optimizer import feature, reference_layers, station_detail, stitched_outcomes
from engine.imagery_reference.raster import RasterSource, RasterStack, configured_sources, grid_cells
from engine.imagery_reference.strips import plan_windows, project_boundary, unwrap
from engine.imagery_reference.tracking import track
from shapely.ops import unary_union

ROUTE = re.compile(r"/api/runs/([a-f0-9]{32})/imagery-reference"
                   r"(?:/(prepare|[a-f0-9]{32})(?:/(strips|detect|reference|check|correct|inspect|apply))?)?")
MAX_BATCHES = 3
MAX_STRIP_PIXELS = 30_000_000


@dataclass
class Batch:
    run: str
    source: object
    source_info: dict
    crs: str
    cells: list
    plans: list
    excluded: list
    fingerprint: str
    lock: Lock = field(default_factory=Lock)
    strips: dict = field(default_factory=dict)
    errors: dict = field(default_factory=dict)
    tracked: dict = field(default_factory=dict)
    outcomes: list | None = None
    applied_run: str | None = None


def get_json(handler, size=128 * 1024):
    if handler.headers.get_content_type() != "application/json":
        raise ValueError("Supply a JSON review request.")
    data = json.loads(read_body(handler, size))
    if not isinstance(data, dict):
        raise ValueError("The review request must contain an object.")
    return data


def saved_document(folder, filename):
    path = folder / (filename + ".geojson")
    return json.loads(path.read_bytes()) if path.is_file() else {
        "type": "FeatureCollection", "features": []}


def preflight(handler):
    if handler.command != "POST" or handler.headers.get_content_type() != "application/json":
        handler.send_json(405, {"error": "Submit a GeoJSON DA boundary."})
        return
    try:
        zones = parse_geojson(read_body(handler, 512 * 1024))
        frame = boundary_frame(zones)
        crs = metric_crs(frame)
        geo = Transformer.from_crs(crs, 4326, always_xy=True)
        area = frame.to_crs(crs).union_all()
        cells = grid_cells(area, geo)
        sources = []
        try:
            stack = RasterStack([*configured_sources(), RasterSource()], crs, frame.total_bounds)
            sources = stack.available
        except ValueError:
            pass
        handler.send_json(200, {"crs": str(crs), "native_grid_cells": len(cells), "sources": sources,
                               "geographic_extent": frame.total_bounds.tolist()})
    except (ValueError, TypeError, KeyError, OSError) as error:
        handler.send_json(422, {"error": str(error)})


def prepare(handler, folder, run, data):
    image = read_body(handler, MAX_TIFF_BYTES)
    settings = json.loads(unquote(handler.headers.get("X-Reference-Options", "%7B%7D")))
    if not isinstance(settings, dict):
        raise ValueError("Use JSON imagery settings.")
    if (image and (handler.headers.get_content_type() != "image/tiff" or image[:4] not in TIFF_MAGIC)):
        raise ValueError("Choose a georeferenced RGB GeoTIFF.")
    if (accuracy := settings.get("positional_accuracy_m")) is not None and (
            type(accuracy) not in (int, float) or not isfinite(accuracy) or accuracy <= 0):
        raise ValueError("Enter a positive positional accuracy in metres, if known.")
    crs = data["crs"]
    manifest = json.loads((folder / "cad_georeference.json").read_bytes())
    geographic = Transformer.from_crs(crs, 4326, always_xy=True)
    boundary = project_boundary(data, crs)
    raster = RasterStack([RasterSource(image, settings)] if image else [*configured_sources(), RasterSource()],
                         crs, geographic.transform_bounds(*boundary.bounds))
    info = raster.info
    search = settings.get("search_buffer_m", 3.5)
    if type(search) not in (int, float) or not isfinite(search) or not .5 <= search <= 8:
        raise ValueError("Enter a curb search width between 0.5 and 8 m per side.")
    plans, excluded = plan_windows(data, crs, float(search))
    cells = grid_cells(boundary, geographic)
    allowed = info["permissions"].get("visualization") is True
    preview, preview_note = None, None
    if allowed:
        try:
            preview = (permitted_overlay(raster.primary.raster, data["boundary"]) if raster.primary.raster else
                       overview(unary_union([shape(item["geometry"]) for item in data["boundary"]["features"]])))
        except (ValueError, RasterioError):
            preview_note = "Map preview is unavailable. Native local processing may still be possible."
    batch = Batch(run, raster, info, crs, cells, plans, excluded, run_fingerprint(folder))
    ident = uuid4().hex
    with handler.server.imagery_reference_lock:
        # Never evict an active review while its worker is using native imagery.
        batches = handler.server.imagery_reference_batches
        if len(batches) >= MAX_BATCHES:
            unused = next((key for key, old in batches.items() if not old.lock.locked()), None)
            if unused is None:
                raise ValueError("Wait for an active imagery review to finish before starting another.")
            del batches[unused]
        batches[ident] = batch
    handler.send_json(201, {"batch_id": ident, "source": info, "available_sources": raster.available, "crs": crs,
                           "cad_base_point": manifest["base_point"], "grid": cells,
                           "eligible_windows": len(plans), "excluded": excluded,
                           "overview": preview, "overview_note": preview_note})


def generate_strips(batch, options):
    selected = options.get("roads")
    if selected is not None and (not isinstance(selected, list) or not all(isinstance(x, str) for x in selected)):
        raise ValueError("Select valid road names.")
    geographic = Transformer.from_crs(batch.crs, 4326, always_xy=True)
    plans = [item for item in batch.plans if selected is None or item.road in selected]
    batch.strips.clear()
    batch.errors.clear()
    batch.tracked.clear()
    batch.outcomes = None
    total = 0

    def process(plan):
        try:
            return unwrap(plan, batch.source, batch.crs, geographic, batch.cells), None
        except (ValueError, RasterioError, OSError) as exc:
            return None, str(exc) if isinstance(exc, ValueError) else "Native imagery window could not be read."

    # Bound both concurrent downloads and retained raster memory.
    with ThreadPoolExecutor(4) as pool:
        for start in range(0, len(plans), 4):
            group = plans[start:start+4]
            if total >= MAX_STRIP_PIXELS:
                batch.errors.update({item.id: "The review reached its raster memory limit. Generate strips by road."
                                     for item in plans[start:]})
                break
            for plan, (strip, error) in zip(group, pool.map(process, group)):
                if strip and total + strip.valid.size <= MAX_STRIP_PIXELS:
                    batch.strips[plan.id] = strip
                    total += strip.valid.size
                else:
                    batch.errors[plan.id] = error or "Generate strips by road to stay within workspace raster capacity."
    return {"strips": [{"id": key, "road": strip.window.road, "station_range_m": [strip.window.start, strip.window.end],
                        "native_gsd_m": strip.gsd, "valid_pixel_fraction": strip.metadata["valid_pixel_fraction"]}
                       for key, strip in batch.strips.items()],
            "failures": batch.errors}


def bundle(features):
    return {"type": "FeatureCollection", "features": features}


def summary(batch):
    outcomes = list(batch.outcomes or [])
    included = {row["window_id"] for row in outcomes}
    for item in batch.plans:
        if item.id not in included:
            outcomes.append({"window_id": item.id, "road_id": item.road,
                             "eligible_length_m": float(item.end-item.start), "observed_length_m": 0.0,
                             "status": "uncertain", "reason": batch.errors.get(item.id, "Road window not processed."),
                             "proposals": []})
    proposals = [p for row in outcomes for p in row["proposals"]]
    return {"windows_examined": len(included), "failed_or_unprocessed": len(outcomes)-len(included),
            "eligible_length_m": sum(row["eligible_length_m"] for row in outcomes),
            "observed_length_m": sum(row["observed_length_m"] for row in outcomes),
            "proposed_length_m": sum(row["length_m"] for row in proposals),
            "proposal_count": len(proposals), "excluded": batch.excluded,
            "proposals": proposals, "windows": outcomes}


def inspect(batch, query):
    key = query.get("strip", [""])[0]
    strip = batch.strips[key]
    rows = batch.tracked.get(key, [])
    index = int(query.get("station", ["0"])[0])
    if index < 0 or (rows and index >= len(rows)):
        raise ValueError("Choose a station within this strip.")
    png = None
    display = strip.metadata["permissions"].get("visualization") is True
    if display:
        rgba = np.dstack((strip.image[..., ::-1], strip.valid.astype("uint8") * 255))
        ok, encoded = cv2.imencode(".png", rgba)
        if ok:
            png = "data:image/png;base64," + b64encode(encoded.tobytes()).decode("ascii")
    trace = station_detail(strip, rows[index]) if rows else None
    if trace is not None and not display:
        trace.update(intensity=[], valid=[])
    return {"metadata": strip.metadata, "image": png, "station_count": len(rows),
            "trace": trace,
            "station_columns": [item["column"] for item in rows],
            "selected_columns": [{"column": item["column"],
                                  "left": item["pair"].left.offset_m, "right": item["pair"].right.offset_m}
                                 for item in rows if item["pair"] is not None]}


def dispatch(handler, folder, root, match, query):
    run, ident, action = match.groups()
    folder = folder / run
    try:
        if ident is None and handler.command == "GET":
            data = read_run(folder)
            for key, filename in (("vectors", "road_centerlines"), ("field_points", "plat_field_points"),
                                  ("row", "plat_row_edges"), ("curves", "plat_corner_arcs")):
                data[key] = saved_document(folder, filename)
            handler.send_json(200, data)
            return
        if ident == "prepare" and action is None and handler.command == "POST":
            data = read_run(folder)
            if data.get("alignment"):
                raise ValueError("Open the original draft to prepare another imagery alignment.")
            prepare(handler, folder, run, data)
            return
        with handler.server.imagery_reference_lock:
            batch = handler.server.imagery_reference_batches.get(ident)
        if batch is None or batch.run != run:
            handler.send_json(404, {"error": "Prepare DA imagery to open a new local review session."})
            return
        if not batch.lock.acquire(blocking=False):
            handler.send_json(409, {"error": "The imagery review is currently processing another step."})
            return
        try:
            geographic = Transformer.from_crs(batch.crs, 4326, always_xy=True)
            if action == "inspect" and handler.command == "GET":
                handler.send_json(200, inspect(batch, query))
                return
            if handler.command != "POST":
                handler.send_json(405, {"error": "Choose an imagery review action."})
                return
            options = get_json(handler)
            if action == "strips":
                handler.send_json(200, generate_strips(batch, options))
            elif action == "detect":
                if not batch.strips:
                    raise ValueError("Generate road-aligned strips with usable imagery first.")
                batch.tracked = {key: track(strip) for key, strip in batch.strips.items()}
                batch.outcomes = None
                result = [item for key, rows in batch.tracked.items()
                          for item in reference_layers(batch.strips[key], rows, geographic)["features"]
                          if item["properties"]["kind"] in {"pixel_candidate", "uncertain"}]
                handler.send_json(200, bundle(result))
            elif action == "reference":
                if not batch.tracked:
                    raise ValueError("Detect reference boundaries first.")
                result = [item for key, rows in batch.tracked.items()
                          for item in reference_layers(batch.strips[key], rows, geographic)["features"]
                          if item["properties"]["kind"] not in {"pixel_candidate", "uncertain"}]
                handler.send_json(200, bundle(result))
            elif action == "check":
                if not batch.tracked:
                    raise ValueError("Detect reference boundaries first.")
                batch.outcomes = stitched_outcomes(((batch.strips[key], rows)
                                                    for key, rows in batch.tracked.items()), geographic)
                report = summary(batch)
                handler.send_json(200, report)
            elif action == "correct":
                if batch.outcomes is None:
                    raise ValueError("Check BOC alignment first.")
                report = summary(batch)
                features = []
                for section in report["proposals"]:
                    key = section["segment_id"]
                    features.extend(feature("corrected_boc", geo, key) for geo in section["corrected_boc"])
                    features.append(feature("corrected_midpoint", section["corrected_midpoint"], key))
                handler.send_json(200, bundle(features))
            elif action == "apply":
                apply_review(handler, folder, root, batch, ident, options, geographic)
            else:
                handler.send_json(404, {"error": "Unknown imagery review action."})
        finally:
            batch.lock.release()
    except FileNotFoundError:
        handler.send_json(404, {"error": "This draft has no saved plat-derived BOC workflow."})
    except (ValueError, TypeError, KeyError, OverflowError) as error:
        handler.send_json(422, {"error": str(error)})
    except (OSError, RasterioError):
        handler.send_json(422, {"error": "The saved drafting run or orthophoto could not be read."})


def apply_review(handler, folder, root, batch, ident, options, geographic):
    if batch.applied_run:
        with handler.server.lock:
            previous = handler.server.jobs.get(batch.applied_run)
            code = previous.process.poll() if previous else 0
        if code is None or code == 0:
            raise ValueError("A reviewed drawing already exists for this session. Start a new review to revise it.")
        batch.applied_run = None
    if batch.outcomes is None or run_fingerprint(folder) != batch.fingerprint:
        raise ValueError("Check alignment against the current saved BOC before applying corrections.")
    votes = options.get("decisions")
    if not isinstance(votes, dict) or any(vote not in {"accept", "reject", "restore"} for vote in votes.values()):
        raise ValueError("Send accepted, rejected or restored section decisions.")
    report = summary(batch)
    known = {item["segment_id"]: item for item in report["proposals"]}
    if any(key not in known for key in votes):
        raise ValueError("A reviewed section does not belong to this batch.")
    accepted = [known[key] for key, value in votes.items() if value == "accept"]
    if not accepted:
        raise ValueError("Accept at least one verified section before exporting a corrected draft.")
    review = {"batch_id": ident, "source": batch.source_info, "decisions": votes,
              "accepted_sections": [section["segment_id"] for section in accepted],
              "accepted_length_m": sum(item["length_m"] for item in accepted),
              "rejected_sections": sum(vote == "reject" for vote in votes.values()),
              "restored_sections": sum(vote == "restore" for vote in votes.values())}
    review["accepted_percent_of_eligible_length"] = (
        100*review["accepted_length_m"]/report["eligible_length_m"] if report["eligible_length_m"] else 0)
    review["archive_id"] = uuid4().hex
    report.update(review=review, grid=batch.cells, windows_metadata={
        key: strip.metadata for key, strip in batch.strips.items()}, crs=batch.crs, original_run=batch.run)
    directory = root / batch.run / ident / review["archive_id"]
    directory.mkdir(parents=True, exist_ok=False)
    evidence = [item for key, rows in batch.tracked.items()
                for item in reference_layers(batch.strips[key], rows, geographic)["features"]]
    (directory / "reference.geojson").write_text(json.dumps(bundle(evidence), allow_nan=False), encoding="utf-8")
    (directory / "qc.json").write_text(json.dumps(report, allow_nan=False), encoding="utf-8")
    run = handler.server.start_boc_alignment(batch.run, profiles=accepted, reference=review)
    batch.applied_run = run
    handler.send_json(202, {"id": run, "review": review})
