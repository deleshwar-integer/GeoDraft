"""Review radius edits and export an independent copy through the saved CAD transform."""
from hashlib import sha256
from io import StringIO
import json
from math import degrees, isfinite
from pathlib import Path

import ezdxf
import numpy as np
from pyproj import Transformer

from engine.curve_refinement.geometry import load_candidates
from engine.curve_refinement.service import Config, geographic_geometry, rmse, validate
from engine.roads.curve_review import calculate_xy_curve
from engine.cad.drafting import fit_model_view

LAYER = "IMAGE_CURVES_APPROVED"


def run_fingerprint(folder):
    digest = sha256()
    for filename in ("da_drafting.dxf", "cad_georeference.json", "plat_corner_arcs.geojson",
                     "plat_boc_edges.geojson", "road_centerlines.geojson", "boundary.geojson", "report.json",
                     "imagery_reference_support.geojson"):
        path = Path(folder) / filename
        if path.is_file():
            digest.update(filename.encode())
            with path.open("rb") as stream:
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(block)
    return digest.hexdigest()


def review_context(folder, report):
    fingerprint = report.get("base_run_fingerprint")
    if not fingerprint or fingerprint != run_fingerprint(folder):
        raise ValueError("The saved base run differs from the reviewed geometry. Run refinement again.")
    return load_candidates(folder), Config(**report["config"])


def review_radius(context, config, record, radius):
    if type(radius) not in (int, float) or not isfinite(radius) or not (
            config.min_radius_m <= radius <= config.max_radius_m):
        raise ValueError("Enter a finite radius within the configured limits.")
    candidate = context[5][record["curve_id"]]
    arc = candidate.arc(float(radius))
    checks = validate(candidate, arc, context, config)
    if not checks["geometry_valid"]:
        raise ValueError(" ".join(checks["validation_failures"]))
    geo = context[1]
    to_grid = Transformer.from_crs(4326, context[0], always_xy=True)
    points = np.asarray([to_grid.transform(*p) for p in record["boundary_points"]]).reshape(-1, 2)
    return arc, {"radius_m": radius, "radius_change_m": radius - candidate.original.radius,
                 "geometry": geographic_geometry(arc.line, geo), "arc": arc.describe(),
                 "fit_rmse_m": rmse(arc, points), **checks}


def export_approved(folder, report, decisions):
    if not isinstance(decisions, dict) or not decisions:
        raise ValueError("Accept at least one curve before exporting.")
    context, config = review_context(folder, report)
    records = {record["curve_id"]: record for record in report["curves"]}
    approved = []
    for curve_id, decision in decisions.items():
        if curve_id not in records or not isinstance(decision, dict):
            raise ValueError("Invalid curve review entry.")
        action = decision.get("action")
        if action in {"rejected", "restored"}:
            continue
        if action != "accepted":
            raise ValueError("Unknown curve review action.")
        record = records[curve_id]
        if "manual_radius_m" in decision:
            radius = decision["manual_radius_m"]
        elif record["status"] == "suggested":
            radius = record["suggested_radius_m"]
        else:
            raise ValueError("This curve has no validated image suggestion to accept.")
        arc, metrics = review_radius(context, config, record, radius)
        for _, previous, _ in approved:
            if arc.line.intersects(previous.line):
                raise ValueError(f"Accepted arcs cross near {curve_id}. Review the selection.")
        approved.append((curve_id, arc, metrics))
    if not approved:
        raise ValueError("Accept at least one curve before exporting.")

    folder = Path(folder)
    drawing = ezdxf.readfile(folder / "da_drafting.dxf")
    metadata = json.loads((folder / "cad_georeference.json").read_bytes())
    projection = Transformer.from_pipeline(metadata["transformation"]["pipeline"])
    scale = metadata["drawing"]["grid_to_drawing_scale"]
    metres_per_unit = metadata["drawing"]["metres_per_unit"]
    offset = np.asarray(metadata["drawing"]["offset_xy"])
    geographic = context[1]
    drawing.layers.new(LAYER, dxfattribs={"color": 3})
    drawing.appids.new("IMAGE_CURVE_QC")
    for curve_id, arc, _ in approved:
        points = arc.points(np.linspace(0, 1, 33))
        lon, lat = geographic.transform(*points.T, errcheck=True)
        xy = np.column_stack(projection.transform(lon, lat, errcheck=True)) * scale + offset
        center, radius, start, sweep = calculate_xy_curve(xy[[0, 16, 32]], None)
        angles = start + sweep * np.linspace(0, 1, len(xy))
        cad_arc = np.array(tuple(center)) + radius * np.column_stack((np.cos(angles), np.sin(angles)))
        cad_error = min(np.max(np.linalg.norm(path - xy, axis=1)) for path in (cad_arc, cad_arc[::-1]))
        if cad_error * metres_per_unit > .02:
            raise ValueError(f"The saved CAD projection distorts {curve_id} beyond the ARC export tolerance.")
        entity = drawing.modelspace().add_arc(center, radius, degrees(start) % 360,
                                              degrees(start + sweep) % 360, dxfattribs={"layer": LAYER})
        entity.set_xdata("IMAGE_CURVE_QC", [(1000, curve_id)])
    fit_model_view(drawing, 15 / metres_per_unit)
    stream = StringIO()
    drawing.write(stream)
    return stream.getvalue().encode(drawing.output_encoding, errors="dxfreplace")
