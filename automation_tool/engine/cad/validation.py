"""Measure saved CAD control points and optional AutoCAD observations."""
import argparse
from itertools import combinations
import json
from math import atan2, degrees, dist, hypot
from pathlib import Path

import numpy as np

from pyproj.enums import TransformDirection
from shapely import get_coordinates

from engine.boundary.core import finite_number
from engine.cad.crs import GEOD
from engine.common.exporter import write_json

CONTROL_TARGET_M = 0.10
ROUND_TRIP_TOLERANCE_M = 0.005
DXF_TOLERANCE_M = 1e-6
CONTROL_LAYER = "GEO_CONTROL_POINTS"


def add_controls(drawing, boundary, projection):
    project = projection.drawing_xy
    geometry = boundary.to_crs(4326).union_all()
    vertices = list(dict.fromkeys(map(tuple, get_coordinates(geometry).tolist())))
    x, y = project(*np.array(vertices).T)
    grid = list(zip(x.tolist(), y.tolist()))
    first = min(range(len(grid)), key=grid.__getitem__)
    start = grid[first]
    second = max(range(len(grid)), key=lambda i: dist(start, grid[i]))
    dx, dy = grid[second][0] - start[0], grid[second][1] - start[1]
    third = max(range(len(grid)), key=lambda i: abs(dx * (grid[i][1] - start[1])
                                                   - dy * (grid[i][0] - start[0])))
    if len({first, second, third}) != 3:
        raise ValueError("Three distributed CAD controls could not be placed on the boundary.")
    drawing.layers.new(CONTROL_LAYER, dxfattribs={"color": 4})
    model = drawing.modelspace()
    height = 0.8 / projection.metres_per_unit
    attributes = {"layer": CONTROL_LAYER}
    controls = []
    for number, index in enumerate((first, second, third), 1):
        control_id = f"CP-{number:02d}"
        xy = grid[index]
        entity = model.add_point(xy, dxfattribs=attributes)
        model.add_text(control_id, height=height, dxfattribs=attributes).set_placement(
            (xy[0] + height, xy[1] + height)
        )
        controls.append({"id": control_id, "lonlat": vertices[index], "expected_xy": xy,
                         "dxf_handle": entity.dxf.handle})
    return controls


def compare_controls(controls, observed, metres_per_unit):
    ids = [control["id"] for control in controls]
    if not isinstance(observed, dict) or set(observed) != set(ids):
        raise ValueError("Supply one drawing X/Y observation for each control ID.")
    positions = []
    for control in controls:
        key = control["id"]
        xy = observed[key]
        if (not isinstance(xy, (tuple, list)) or len(xy) != 2
                or not all(finite_number(value) for value in xy)):
            raise ValueError(f"{key} requires finite drawing X/Y.")
        error = dist(control["expected_xy"], xy) * metres_per_unit
        positions.append({"id": key, "observed_xy": xy, "position_error_m": error})
    baselines = []
    for start, end in combinations(controls, 2):
        a, b = start["expected_xy"], end["expected_xy"]
        u, v = observed[start["id"]], observed[end["id"]]
        dx, dy = b[0] - a[0], b[1] - a[1]
        ox, oy = v[0] - u[0], v[1] - u[1]
        length, measured = hypot(dx, dy), hypot(ox, oy)
        ground = GEOD.inv(*start["lonlat"], *end["lonlat"])[2]
        baselines.append({
            "start": start["id"], "end": end["id"],
            "geodesic_length_m": ground, "expected_grid_length_m": length * metres_per_unit,
            "observed_grid_length_m": measured * metres_per_unit,
            "grid_vs_geodesic_ppm": (length * metres_per_unit / ground - 1) * 1e6,
            "scale_error_ppm": (measured / length - 1) * 1e6,
            "rotation_error_deg": degrees(atan2(dx * oy - dy * ox, dx * ox + dy * oy)) if measured else None,
        })
    maximum = max(item["position_error_m"] for item in positions)
    return {"max_position_error_m": maximum, "positions": positions, "baselines": baselines}


def validate_controls(drawing, projection, controls, base_error, path_count):
    transformer = projection.candidate.transformer
    base_lonlat = projection.base["longitude"], projection.base["latitude"]
    round_trips = []
    for lonlat in [base_lonlat, *(control["lonlat"] for control in controls)]:
        restored = transformer.transform(*projection.project(*lonlat), direction=TransformDirection.INVERSE,
                                         errcheck=True)
        round_trips.append(GEOD.inv(*lonlat, *restored)[2])
    observed = {}
    for control in controls:
        entity = drawing.entitydb[control["dxf_handle"]]
        if entity.dxftype() != "POINT" or entity.dxf.layer != CONTROL_LAYER:
            raise ValueError("Generated DXF lost a geographic control point.")
        observed[control["id"]] = tuple(entity.dxf.location)[:2]
    cad = compare_controls(controls, observed, projection.metres_per_unit)
    if max(round_trips) > ROUND_TRIP_TOLERANCE_M or cad["max_position_error_m"] > DXF_TOLERANCE_M:
        raise ValueError("Generated DXF failed the coordinate round-trip or control-point tolerance.")
    return {
        "controls": controls,
        "numerical_transformation": {"status": "passed", "max_round_trip_m": max(round_trips),
                                     "tolerance_m": ROUND_TRIP_TOLERANCE_M,
                                     "reported_datum_accuracy_m": projection.candidate.info["operation_accuracy_m"]},
        "cad_entity_coordinates": {"status": "passed", "tolerance_m": DXF_TOLERANCE_M,
                                   "base_point_error_m": base_error, "checked_paths": path_count, **cad},
        "autocad_geolocation": {"status": "pending_application_test", "proposed_target_m": CONTROL_TARGET_M},
        "source_data_accuracy": {"status": "not_measured", "control_source": "boundary vertices",
                                 "survey_control_required": True},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("georeference", help="cad_georeference.json from the export")
    parser.add_argument("observations", help="JSON with AutoCAD build and control-point WCS coordinates")
    parser.add_argument("output", help="Path for the combined validation report")
    args = parser.parse_args()
    metadata = json.loads(Path(args.georeference).read_text(encoding="utf-8-sig"))
    observations = json.loads(Path(args.observations).read_text(encoding="utf-8-sig"))
    if not isinstance(observations, dict) or not isinstance(observations.get("autocad_build"), str):
        parser.error("Include the observed AutoCAD build and control-point WCS coordinates.")
    validation = metadata["validation"]
    try:
        measured = compare_controls(validation["controls"], observations.get("controls"),
                                    metadata["drawing"]["metres_per_unit"])
    except ValueError as exc:
        parser.error(str(exc))
    validation["autocad_geolocation"] = {
        "status": "within_target" if measured["max_position_error_m"] <= CONTROL_TARGET_M else "outside_target",
        "autocad_build": observations["autocad_build"], "proposed_target_m": CONTROL_TARGET_M, **measured,
    }
    write_json(Path(args.output), validation)


if __name__ == "__main__":
    main()
