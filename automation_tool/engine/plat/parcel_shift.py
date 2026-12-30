"""Shift each road's plat corridor rigidly so its ROW lands on the parcel frontage line.

Parcels come from surveyed lat/long and are treated as correct. For every road, the ROW lines are sampled and
each sample is paired with the nearest parcel edge that runs parallel to it. One rigid motion per road (a shift
and a small rotation) is fitted to those gaps and applied to every line of that road (ROW, BOC, EOC, BOC
centerline, BOC midpoints and the width dimensions). A rigid motion keeps every width and length, so no imported
measurement changes.
"""
import math

import numpy as np
from pyproj import Transformer
from shapely import transform
from shapely.geometry import LineString, Point, mapping, shape
from shapely.strtree import STRtree

from shapely.affinity import rotate, translate

from engine.boc.alignment import placed
from engine.roads.geometry import line_parts

SEARCH_M = 6.0
MAX_SHIFT_M = 4.0
MIN_SAMPLES = 10
MIN_SHIFT_M = .05
MAX_ROTATION_DEG = 1.0
ON_LINE_M = .3
STEP_M = 2.0
PARALLEL = math.cos(math.radians(12))


class RigidShift:
    """Rotate by a small angle about the road's sample centre, then shift; distances are unchanged."""

    def __init__(self, centre, angle, shift):
        self.centre, self.angle, self.shift = tuple(centre), float(angle), tuple(map(float, shift))

    def apply(self, geometry):
        turned = rotate(geometry, self.angle, origin=self.centre, use_radians=True)
        return translate(turned, xoff=self.shift[0], yoff=self.shift[1])

    def displacement(self, point):
        moved = self.apply(Point(point))
        return math.dist(moved.coords[0], point)


def parcel_edges(parcels, crs):
    edges = []
    for geometry in parcels.to_crs(crs).geometry:
        if geometry is None or geometry.is_empty:
            continue
        for polygon in getattr(geometry, "geoms", [geometry]):
            if polygon.geom_type != "Polygon":
                continue
            for ring in (polygon.exterior, *polygon.interiors):
                coords = list(ring.coords)
                edges += [LineString([a, b]) for a, b in zip(coords, coords[1:]) if math.dist(a, b) > 1]
    return edges


def frontage_gaps(lines, edges, tree):
    """Each ROW sample's position, unit normal and signed gap to the nearest parallel parcel edge."""
    positions, normals, gaps = [], [], []
    for line in lines:
        for index in range(1, int(line.length // STEP_M)):
            station = index * STEP_M
            here = np.asarray(line.interpolate(station).coords[0])
            ahead = np.asarray(line.interpolate(min(line.length, station + .5)).coords[0])
            direction = ahead - here
            if np.linalg.norm(direction) < 1e-6:
                continue
            direction /= np.linalg.norm(direction)
            normal = np.array([-direction[1], direction[0]])
            best = None
            for position in tree.query(Point(here).buffer(SEARCH_M)):
                a, b = (np.asarray(point) for point in edges[position].coords)
                length = np.linalg.norm(b - a)
                unit = (b - a) / length
                if abs(unit @ direction) < PARALLEL:
                    continue
                along = (here - a) @ unit
                if along < -.5 or along > length + .5:
                    continue
                gap = (a + along * unit - here) @ normal
                if abs(gap) <= SEARCH_M and (best is None or abs(gap) < abs(best)):
                    best = gap
            if best is not None:
                positions.append(here)
                normals.append(normal)
                gaps.append(best)
    return np.asarray(positions).reshape(-1, 2), np.asarray(normals).reshape(-1, 2), np.asarray(gaps)


def fit_rigid(positions, normals, gaps):
    """A least-squares shift and small rotation, refitted without the samples it cannot explain (corner lots,
    driveways). The gap at a sample is modelled as normal . (shift + angle * perpendicular(position - centre))."""
    centre = positions.mean(axis=0)
    offset = positions - centre
    turn = (normals * np.column_stack([-offset[:, 1], offset[:, 0]])).sum(axis=1)
    design = np.column_stack([normals, turn])
    keep = np.ones(len(gaps), bool)
    solution = np.zeros(3)
    for _ in range(4):
        rows, values = design[keep], gaps[keep]
        ridge = np.diag([.01, .01, 1e-6]) * len(values)  # a straight road fixes only the cross-road shift
        solution = np.linalg.solve(rows.T @ rows + ridge, rows.T @ values)
        residual = np.abs(design @ solution - gaps)
        refit = residual <= max(.5, 2.5 * float(np.median(residual[keep])))
        if refit.sum() < MIN_SAMPLES or (refit == keep).all():
            break
        keep = refit
    angle = float(solution[2])
    # Rotating about the centre moves the centre by nothing, so the fitted shift is applied after the turn.
    return RigidShift(centre, angle, solution[:2]), design @ solution, keep


def shift_corridors_to_parcels(estimates, centers, dimensions, points, parcels, crs):
    """Move each road's corridor onto its parcel frontage in place; return what was done per road."""
    report = {"status": "unavailable", "search_m": SEARCH_M, "max_shift_m": MAX_SHIFT_M, "roads": {},
              "note": "Rigid per-road shift and rotation of ROW, BOC, EOC, centerline, midpoints and dimensions. Widths unchanged."}
    if parcels is None or parcels.empty:
        report["reason"] = "No parcels; corridor kept at its plat position."
        return report
    edges = parcel_edges(parcels, crs)
    if not edges:
        report["reason"] = "No parcel polygon edges; corridor kept at its plat position."
        return report
    tree = STRtree(edges)
    to_grid = Transformer.from_crs(4326, crs, always_xy=True).transform
    to_geo = Transformer.from_crs(crs, 4326, always_xy=True).transform
    row_lines = {}
    for feature in estimates:
        props = feature["properties"]
        if props.get("feature") == "ROW" and props.get("road"):
            projected = transform(shape(feature["geometry"]), to_grid, interleaved=False)
            row_lines.setdefault(props["road"], []).extend(line_parts(projected))
    shifts = {}
    for road, lines in row_lines.items():
        positions, normals, gaps = frontage_gaps(lines, edges, tree)
        if len(gaps) < MIN_SAMPLES:
            report["roads"][road] = {"status": "skipped", "reason": "Too little parallel parcel frontage near ROW.",
                                     "samples": int(len(gaps))}
            continue
        motion, predicted, keep = fit_rigid(positions, normals, gaps)
        # Judge on every sample, not only the ones the fit kept, so a road whose parcels are wider or narrower
        # than its ROW (which no rigid move can fix) is left where it is.
        residual = np.abs(predicted - gaps)
        before, after = float(np.median(np.abs(gaps))), float(np.median(residual))
        on_before, on_after = float(np.mean(np.abs(gaps) < ON_LINE_M)), float(np.mean(residual < ON_LINE_M))
        # The move is measured where parcels are; line ends outside the DA are clipped away later.
        largest = max(motion.displacement(point) for point in positions)
        detail = {"samples": int(len(gaps)), "fitted_samples": int(keep.sum()),
                  "shift_xy_m": [round(v, 3) for v in motion.shift],
                  "rotation_deg": round(math.degrees(motion.angle), 4), "max_move_m": round(largest, 3),
                  "median_gap_before_m": round(before, 3), "median_gap_after_m": round(after, 3),
                  "on_frontage_before": round(on_before, 3), "on_frontage_after": round(on_after, 3),
                  "preserves_widths": True}
        if largest > MAX_SHIFT_M or abs(math.degrees(motion.angle)) > MAX_ROTATION_DEG:
            report["roads"][road] = {**detail, "status": "skipped", "reason": "Move larger than the allowed maximum."}
        elif largest < MIN_SHIFT_M or before < ON_LINE_M / 2:
            report["roads"][road] = {**detail, "status": "unchanged", "reason": "ROW already on parcel frontage."}
        elif after >= before or on_after <= on_before:
            report["roads"][road] = {**detail, "status": "unchanged",
                                     "reason": "No rigid move improves the fit; parcels and ROW differ in width here."}
        else:
            report["roads"][road] = {**detail, "status": "shifted"}
            shifts[road] = motion
    for feature in [*estimates, *points]:
        if adjustment := shifts.get(feature["properties"].get("road")):
            feature["geometry"] = mapping(placed(shape(feature["geometry"]), adjustment, to_grid, to_geo))
            feature["properties"]["parcel_shift_m"] = report["roads"][feature["properties"]["road"]]["max_move_m"]
    for row in [*centers, *dimensions]:
        if adjustment := shifts.get(row.get("road")):
            row["geometry"] = placed(row["geometry"], adjustment, to_grid, to_geo)
    report["status"] = "shifted" if shifts else "no_change"
    report["shifted_roads"] = len(shifts)
    return report
