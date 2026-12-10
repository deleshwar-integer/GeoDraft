"""Coordinate-system routes: catalogue search, suggestions for a boundary, and the projection preview."""
from app.routes.boundary import boundary_for_run
from app.routes.runs import run_options
from engine.boundary.core import BoundaryError, boundary_frame, is_lonlat, load_boundary, parse_geojson
from engine.cad.crs import NATIVE_GEOLOCATION_WARNING, saved_cad_options, search_cad_crs, select_cad_crs, suggest_cad_crs
from engine.cad.drafting import native_geodata_definition


def search(handler, data):
    handler.send_json(200, {"results": search_cad_crs(data.get("query"))})


def suggest(handler, data):
    boundary = boundary_for_run(handler, data)
    results = suggest_cad_crs(boundary_frame(parse_geojson(boundary.encode("utf-8"))), data.get("unit"))
    handler.send_json(200, {"results": results})


def preview(handler, data):
    _, review_from, cad = run_options(data)
    preview_crs(handler, data, review_from, cad)


def preview_crs(handler, data, review_from, cad):
    base_point = data.get("base_point")
    if base_point is not None and (review_from or not is_lonlat(base_point) or abs(base_point[1]) >= 90):
        raise BoundaryError("invalid_base_point", "Supply a valid WGS84 base point for a new project.", 400)
    if review_from:
        with handler.server.lock:
            previous = handler.server.jobs.get(review_from)
        if previous is None or previous.process.poll() != 0:
            raise BoundaryError("invalid_review_run", "Choose a completed run from this server session.", 400)
        boundary = load_boundary(previous.folder / "boundary.geojson")
        if cad is None and (saved := previous.folder / "cad_georeference.json").is_file():
            cad = saved_cad_options(saved)
    else:
        text = boundary_for_run(handler, data, require_approval=False)
        content = text.encode("utf-8")
        boundary = boundary_frame(parse_geojson(content), supplied_base=base_point)
    projection = select_cad_crs(boundary, cad)
    preview = projection.describe()
    preview["native_dxf_geolocation"] = bool(native_geodata_definition(projection.candidate.crs))
    if preview["native_dxf_geolocation"]:
        preview["warnings"].remove(NATIVE_GEOLOCATION_WARNING)
    handler.send_json(200, preview)
