"""Road review routes: curve previews against a saved run, and edge-to-edge width measurement."""
import json
import re

from app import config
from engine.boundary.core import BoundaryError, is_lonlat, load_boundary
from engine.cad.crs import GEOD, saved_cad_options, select_cad_crs
from engine.roads.curve_review import curve_features
from engine.roads.width import FEET_TO_METRES


def preview_curves(handler, data):
    run_id = data.get("run")
    if not isinstance(run_id, str) or not re.fullmatch(r"[0-9a-f]{32}", run_id):
        raise BoundaryError("invalid_review_run", "Choose a completed drafting run.", 400)
    folder = config.RUNS / run_id
    if not (folder / "cad_georeference.json").is_file():
        raise BoundaryError("invalid_review_run", "Drafting run not found.", 404)
    projection = select_cad_crs(
        load_boundary(folder / "boundary.geojson"),
        saved_cad_options(folder / "cad_georeference.json"),
    )
    try:
        curves = curve_features(data.get("curves"), projection)
    except ValueError as error:
        raise BoundaryError("invalid_curve", str(error), 400) from error
    handler.send_json(200, json.loads(curves.to_json(drop_id=True)))


def measure_width(handler, data):
    left, right = data.get("left"), data.get("right")
    if not is_lonlat(left) or not is_lonlat(right):
        raise BoundaryError("invalid_edge_points", "Enter two valid WGS84 longitude and latitude pairs.", 400)
    _, _, width_m = GEOD.inv(*left, *right)
    if not 0.5 <= width_m <= 60:
        raise BoundaryError("invalid_width", "Edge-to-edge distance must be between 0.5 m and 60 m.", 400)
    handler.send_json(200, {"width_m": width_m, "width_ft": width_m / FEET_TO_METRES})
