"""Run routes: create an extraction run, saved-run status and downloads, and the hand-edited manual draft."""
from dataclasses import dataclass
import json
import re
from uuid import UUID

from app import config
from app.payload import read_json_object, send_failure
from app.routes.boundary import boundary_for_run
from engine.boundary.core import BoundaryError, boundary_frame, is_lonlat, parse_geojson
from engine.cad.crs import cad_options, select_cad_crs
from engine.cad.manual_draft import build_manual_draft
from engine.engineering.layers import LAYERS
from engine.engineering.station_redraft import validate_station
from engine.plat.run import extract_plat_input
from engine.roads.width import parse_width
from engine.sources.osm_fetcher import NETWORK_TYPES
from engine.visualization.preview import render_saved_preview


@dataclass
class RunRequest:
    """A validated POST /api/runs request, ready to start."""
    network_type: str
    boundary: str | None
    engineering: dict | None
    review_from: str | None
    cad: dict | None
    source: str


def run_options(data):
    """Validate the options shared by the run and CRS-preview requests."""
    network_type = data.get("network_type", "all")
    if network_type not in NETWORK_TYPES:
        raise BoundaryError("invalid_network_type", "Select a supported network type.", 400)
    review_from = data.get("review_run")
    if review_from is not None and (not isinstance(review_from, str)
                                    or not re.fullmatch(r"[0-9a-f]{32}", review_from)):
        raise BoundaryError("invalid_review_run", "Choose a completed run.", 400)
    cad = data.get("cad")
    if cad is not None:
        cad = cad_options(cad)
    return network_type, review_from, cad


def prepare(handler, data):
    """Validate a POST /api/runs request and describe the run to start."""
    network_type, review_from, cad = run_options(data)
    source = data.get("source", "legacy")
    if source not in ("legacy", "osm", "overture") or (review_from is not None and source != "legacy"):
        raise BoundaryError("invalid_source", "Choose OSM or Overture for a new extraction.", 400)
    boundary = None if review_from is not None else boundary_for_run(handler, data)
    base_point = data.get("base_point")
    if base_point is not None:
        if review_from is not None or not is_lonlat(base_point) or abs(base_point[1]) >= 90:
            raise BoundaryError("invalid_base_point", "Enter a valid WGS84 base point for a new extraction.", 400)
        document = json.loads(boundary)
        for feature in document["features"]:
            feature["properties"]["cad_base_point"] = base_point
            feature["properties"]["base_point_source"] = "provided"
        boundary = json.dumps(document)
    if review_from is None:
        cad = cad_options(cad)
        content = boundary.encode("utf-8")
        select_cad_crs(boundary_frame(parse_geojson(content)), cad)
    engineering = data.get("engineering")
    if engineering is not None and not isinstance(engineering, dict):
        raise BoundaryError("invalid_engineering", "Engineering options must be an object.", 400)
    if engineering and "parcels" in engineering:
        from engine.sources.parcels.service import validate_options, ParcelError
        try:
            validate_options(engineering["parcels"])
        except ParcelError as error:
            raise BoundaryError("invalid_parcels", str(error), 400) from error
    if review_from is None:
        engineering = {**(engineering or {}), "parcels": {"enabled": True, "mode": "auto", "allow_regrid": True}}
    if "plat_run" in data:
        if review_from:
            raise BoundaryError("invalid_plat_selection", "Start a new extraction for a new plat selection.", 400)
        engineering = {**(engineering or {}), "plat_inputs": extract_plat_input(config.PLAT_RUNS, data["plat_run"])}
    elif engineering and "plat_inputs" in engineering:
        raise BoundaryError("invalid_plat_selection", "Choose a saved plat survey location.", 400)
    if engineering and "station_measurements" in engineering:
        if not review_from:
            raise BoundaryError("invalid_stations", "Create the base layout before entering measurements.", 400)
        try:
            engineering["station_measurements"] = station_measurements(
                review_from, engineering["station_measurements"])
        except (OSError, ValueError, KeyError, TypeError) as exc:
            raise BoundaryError("invalid_stations", str(exc), 400) from exc
    if engineering:
        road_options = engineering.get("roads", {})
        if not isinstance(road_options, dict):
            raise BoundaryError("invalid_engineering", "Road corrections must be an object.", 400)
        for correction in road_options.values():
            if not isinstance(correction, dict):
                raise BoundaryError("invalid_engineering", "Each road correction must be an object.", 400)
            for key in ("width", "survey"):
                if key in correction:
                    try:
                        width_m = parse_width(correction[key])
                        if not 0.5 <= width_m <= 60:
                            raise ValueError("Enter a width between 0.5 m and 60 m.")
                    except ValueError as exc:
                        raise BoundaryError("invalid_width", str(exc), 400) from exc
    return RunRequest(network_type, boundary, engineering, review_from, cad, source)


def start(handler, request):
    network_type, boundary, engineering = request.network_type, request.boundary, request.engineering
    review_from, cad, source = request.review_from, request.cad, request.source
    try:
        if source != "legacy":
            job_id = handler.server.start_job(network_type, boundary, engineering, cad=cad, source=source)
        elif cad is not None:
            job_id = handler.server.start_job(network_type, boundary, engineering, review_from, cad)
        elif review_from is not None:
            job_id = handler.server.start_job(network_type, None, engineering, review_from)
        elif engineering is None:
            job_id = handler.server.start_job(network_type, boundary)
        else:
            job_id = handler.server.start_job(network_type, boundary, engineering)
    except ValueError as exc:
        handler.send_json(400, {"error": str(exc)})
        return
    except OSError as exc:
        handler.log_error("Could not start extraction: %s", exc)
        handler.send_json(500, {"error": "Could not start extraction. Check the server log."})
        return
    if job_id is None:
        handler.send_json(409, {"error": "An extraction is already running."})
        return
    handler.send_json(202, {"id": job_id})


def station_measurements(run_id, submitted):
    if not isinstance(submitted, dict):
        raise ValueError("Checkpoint measurements must be an object.")
    path = config.RUNS / run_id / "review_points.geojson"
    if not path.is_file():
        raise ValueError("Run extraction again to create editable checkpoints for this layout.")
    features = json.loads(path.read_text(encoding="utf-8"))["features"]
    by_id = {feature["properties"].get("checkpoint_id"): feature for feature in features}
    normalized = {}
    edited_roads = set()
    for key, value in submitted.items():
        if key not in by_id or not isinstance(value, dict):
            raise ValueError("Select a checkpoint from the current base layout.")
        feature = by_id[key]
        props = feature["properties"]
        road = props["road_id"]
        entry = {name: value.get(name) for name in ("width_m", "offset_m", "radius_m", "span_m", "bend_side")}
        if entry["radius_m"] is not None and entry["span_m"] is None and not props.get("controls"):
            raise ValueError("A radius on a straight checkpoint also needs a chord span and bend side.")
        entry.update(point=feature["geometry"]["coordinates"], road=road, station_m=props["station_m"])
        validate_station(entry)
        normalized[key] = entry
        edited_roads.add(road)
    missing = sum(key not in normalized and feature["properties"]["road_id"] in edited_roads
                  for key, feature in by_id.items())
    if missing:
        raise ValueError(f"Fill {missing} remaining width checkpoints on the roads being redrafted.")
    return normalized


def manual_draft(handler, run_id: str) -> None:
    """Export a saved run with road lines the engineer edited in the workbench."""
    if handler.headers.get_content_type() != "application/json":
        handler.send_json(415, {"error": "Expected JSON."})
        return
    try:
        data = read_json_object(handler)
        file_format = data.get("format", "zip")
        if file_format not in ("dxf", "zip"):
            raise BoundaryError("invalid_format", "Choose a dxf or zip export.", 400)
        dxf, package, _summary = build_manual_draft(config.RUNS / run_id, data.get("layers"), data.get("drafting"),
                                                    all_layers=data.get("all_layers") is True)
    except Exception as error:
        send_failure(handler, error, log="Could not export the manual draft",
                     message="Manual draft export failed. Check the server log.")
        return
    if file_format == "dxf":
        handler.send_data(200, dxf, "application/dxf", f"da_drafting_{run_id[:8]}_manual.dxf")
    else:
        handler.send_data(200, package, "application/zip", f"cad_autocad_{run_id[:8]}_manual.zip")


def handle_manual_draft(handler):
    match = re.fullmatch(r"/api/runs/([0-9a-f]{32})/manual-draft", handler.path)
    if not match:
        return False
    manual_draft(handler, match[1])
    return True


def handle_get(handler):
    parts = handler.path.strip("/").split("/")
    if len(parts) == 3 and parts[:2] == ["api", "runs"]:
        with handler.server.lock:
            job = handler.server.jobs.get(parts[2])
        if job is not None:
            handler.send_json(200, job.status())
            return True
    if len(parts) == 3 and parts[0] == "runs" and parts[2] in config.ARTIFACTS:
        try:
            job_id = UUID(parts[1]).hex
        except ValueError:
            job_id = None
        if job_id == parts[1]:
            artifact = config.RUNS / job_id / parts[2]
            if artifact.is_file():
                if artifact.name == "preview.html":
                    try:
                        body = render_saved_preview(
                            artifact.parent, LAYERS,
                            google_satellite_endpoint=handler.server.google_satellite.endpoint,
                            # added to the page as it is served; never stored in the saved preview file
                            google_maps_js_key=getattr(handler.server.google_satellite, "browser_key", None) or None,
                        ).encode("utf-8")
                    except (OSError, ValueError, KeyError):
                        handler.log_error("Could not refresh saved preview for %s", job_id)
                        body = artifact.read_bytes()
                    handler.send_data(200, body, "text/html; charset=utf-8")
                    return True
                content_type = {".zip": "application/zip", ".dxf": "application/dxf",
                                ".geojson": "application/geo+json"}[artifact.suffix]
                download_name = None
                if artifact.suffix in {".dxf", ".zip"}:
                    download_name = f"{artifact.stem}_{job_id[:8]}{artifact.suffix}"
                handler.send_data(200, artifact.read_bytes(), content_type, download_name)
                return True
    return False
