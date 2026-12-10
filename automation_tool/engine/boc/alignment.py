"""Align plat-derived BOC corridors using reviewed cross-sections."""
from dataclasses import dataclass
from math import atan2, degrees, hypot, isfinite

import numpy as np
from pyproj import Transformer
from shapely import get_parts, transform
from shapely.affinity import translate
from shapely.geometry import LineString, MultiLineString, Point, mapping, shape

from engine.boundary.core import is_lonlat
from engine.plat.geometry import UNIT_METRES
from engine.roads.geometry import line_parts


MAX_FIXED_SHIFT_M = 4.0


@dataclass(frozen=True)
class FixedShift:
    east_m: float
    north_m: float

    def apply(self, geometry):
        return translate(geometry, xoff=self.east_m, yoff=self.north_m)

    def describe(self):
        return {"mode": "automatic_fixed_width", "center_shift_m": hypot(self.east_m, self.north_m),
                "shift_xy_m": [self.east_m, self.north_m], "rotation_deg": 0.0,
                "preserves_widths": True}


def fixed_shifts(axes, shifts):
    if (not isinstance(shifts, dict) or not shifts or any(road not in axes for road in shifts)
            or any(not isinstance(vector, list) or len(vector) != 2
                   or not all(type(value) in (int, float) and isfinite(value) for value in vector)
                   or hypot(*vector) > MAX_FIXED_SHIFT_M + 1e-8 for vector in shifts.values())):
        raise ValueError("Invalid image-derived BOC translations.")
    return {road: FixedShift(*vector) for road, vector in shifts.items()}


@dataclass(frozen=True)
class Alignment:
    origin: np.ndarray
    target: np.ndarray
    rotation: np.ndarray
    rotation_deg: float
    widths_m: tuple
    direction: np.ndarray
    span: float
    span_change: float
    ratios: np.ndarray

    def apply(self, geometry):
        normal = np.array([-self.direction[1], self.direction[0]])

        def adjusted(points):
            delta = points - self.origin
            fraction = np.clip(delta @ self.direction / self.span, 0, 1)
            lateral = delta @ normal
            side = (lateral > 0).astype(int)
            scale = self.ratios[0, side] * (1-fraction) + self.ratios[1, side] * fraction
            delta += (fraction*self.span_change)[:, None] * self.direction
            delta += ((scale-1)*lateral)[:, None] * normal
            return delta @ self.rotation + self.target

        return transform(self.with_control_vertices(geometry), adjusted)

    def with_control_vertices(self, geometry):
        if geometry.geom_type == "MultiLineString":
            return MultiLineString([self.with_control_vertices(line) for line in geometry.geoms])
        if geometry.geom_type != "LineString" or geometry.is_empty:
            return geometry
        points = np.asarray(geometry.coords)[:, :2]
        positions = (points - self.origin) @ self.direction
        output = [points[0]]
        for first, second, start, end in zip(points, points[1:], positions, positions[1:]):
            low, high = sorted((start, end))
            cuts = [station for station in (0, self.span) if low + 1e-6 < station < high - 1e-6]
            for station in sorted(cuts, reverse=end < start):
                output.append(first + (second-first)*((station-start)/(end-start)))
            output.append(second)
        return LineString(output)

    def describe(self):
        old_mid = self.origin + self.direction * (self.span/2)
        new_mid = self.target + (self.direction @ self.rotation) * ((self.span + self.span_change)/2)
        return {"center_shift_m": float(np.linalg.norm(new_mid-old_mid)),
                "rotation_deg": self.rotation_deg, "observed_widths_m": list(self.widths_m)}


def edge_offsets(edges, center, normal):
    cross_section = LineString([center-60*normal, center+60*normal])
    offsets = [(np.asarray(point.coords[0])-center) @ normal
               for edge in edges for point in get_parts(edge.intersection(cross_section))
               if point.geom_type == "Point" and not point.is_empty]
    right = max((value for value in offsets if value < -.10), default=None)
    left = min((value for value in offsets if value > .10), default=None)
    if right is None or left is None:
        raise ValueError("Both modeled BOC sides must be present at each control. Pick stations away from the junction.")
    return -right, left


def fit_alignment(lines, edges, controls, to_grid):
    if (not isinstance(controls, list) or len(controls) != 2
            or any(not isinstance(pair, list) or len(pair) != 2
                   or not all(is_lonlat(point) for point in pair) for pair in controls)):
        raise ValueError("Pick the two visible curb sides at each of two road stations.")
    points = np.asarray([[to_grid(*point, errcheck=True) for point in pair] for pair in controls])
    widths = np.linalg.norm(points[:, 1] - points[:, 0], axis=1)
    if np.any(widths < .5) or np.any(widths > 60):
        raise ValueError("Each cross-section must span 0.5 to 60 metres between curbs.")
    targets = points.mean(axis=1)
    nearest = []
    for target in targets:
        point = Point(target)
        line = min(lines, key=lambda item: item.distance(point))
        station = line.project(point)
        anchor = line.interpolate(station)
        if anchor.distance(point) > 30:
            raise ValueError("Both stations must be within 30 m of the selected road axis.")
        nearest.append((line, station, np.asarray(anchor.coords[0])))
    if nearest[0][0] is not nearest[1][0]:
        raise ValueError("Choose both stations on the same continuous road section.")
    anchors = np.array([entry[2] for entry in nearest])
    direction = anchors[1] - anchors[0]
    distance = np.linalg.norm(direction)
    target_vector = targets[1] - targets[0]
    target_length = np.linalg.norm(target_vector)
    if min(distance, target_length) < 8:
        raise ValueError("Place the two cross-sections at least 8 m apart along the road.")
    # A rigid adjustment is appropriate for two stations along a straight approach.
    line = nearest[0][0]
    start, end = sorted(entry[1] for entry in nearest)
    if (end - start) / distance > 1.02:
        raise ValueError("Choose a straight approach between the two stations.")
    both = (points[:, 1] - points[:, 0]) / widths[:, None]
    new_axis = target_vector / target_length
    if np.max(np.abs(both @ new_axis)) > .35:
        raise ValueError("Pick curb endpoints across the road, approximately perpendicular to its direction.")
    a, b = direction / distance, new_axis
    cross = a[0] * b[1] - a[1] * b[0]
    dot = float(a @ b)
    angle = degrees(atan2(cross, dot))
    if abs(angle) > 15 or abs(distance - target_length) > max(.75, distance*.08):
        raise ValueError("The selected points require more than a local shift and rotation.")
    normal = np.array([-a[1], a[0]])
    new_normal = np.array([-b[1], b[0]])
    base_half_widths = np.asarray([edge_offsets(edges, anchor, normal) for anchor in anchors])
    observed_half_widths = np.abs((points[:, 1] - points[:, 0]) @ new_normal) / 2
    ratios = observed_half_widths[:, None] / base_half_widths
    if np.any(ratios < .35) or np.any(ratios > 3):
        raise ValueError("The curb widths differ substantially from the modeled corridor. Review the picked sides.")
    return Alignment(anchors[0], targets[0], np.array([[dot, cross], [-cross, dot]]), angle,
                     tuple(map(float, 2*observed_half_widths)), a, float(distance),
                     float(target_length-distance), ratios)


def alignments(axes, edges, controls, crs):
    to_grid = Transformer.from_crs(4326, crs, always_xy=True).transform
    if not isinstance(controls, dict) or not controls or any(key not in axes for key in controls):
        raise ValueError("Choose one or more roads with a saved BOC midpoint alignment.")
    return {name: fit_alignment(axes[name], edges.get(name, ()), points, to_grid)
            for name, points in controls.items()}


def axes_by_road(records, crs):
    to_grid = Transformer.from_crs(4326, crs, always_xy=True).transform
    axes = {}
    for record in records:
        geometry = transform(record["geometry"], to_grid, interleaved=False)
        axes.setdefault(record["road"], []).extend(line_parts(geometry))
    return {road: parts for road, parts in axes.items() if parts}


def placed(geometry, adjustment, to_grid, to_geo):
    projected = transform(geometry, to_grid, interleaved=False)
    moved = adjustment.apply(projected)
    return transform(moved, to_geo, interleaved=False)


def align_boc_geometry(edges, centers, dimensions, points, crs, controls, *, shifts=None):
    """Apply only to modeled BOC geometry before the existing junction cleanup."""
    axes = axes_by_road(centers, crs)
    if shifts:
        adjustments = fixed_shifts(axes, shifts)
    else:
        projected_edges = axes_by_road([
            {"road": feature["properties"]["road"], "geometry": shape(feature["geometry"])}
            for feature in edges if feature["properties"]["feature"] == "BOC"
        ], crs)
        adjustments = alignments(axes, projected_edges, controls, crs)
    to_grid = Transformer.from_crs(4326, crs, always_xy=True).transform
    to_geo = Transformer.from_crs(crs, 4326, always_xy=True).transform
    for feature in [*edges, *points]:
        props = feature["properties"]
        adjustment = adjustments.get(props.get("road"))
        if adjustment and props["feature"] in {"BOC", "boc_midpoint"}:
            feature["geometry"] = mapping(placed(shape(feature["geometry"]), adjustment, to_grid, to_geo))
            props["status"] = "imagery_shifted_boc" if shifts else "engineer_aligned_boc"
    for row in centers:
        if adjustment := adjustments.get(row["road"]):
            row["geometry"] = placed(row["geometry"], adjustment, to_grid, to_geo)
            row["reference"] = ("Stage 2 imagery-based fixed-width BOC shift" if shifts
                                else "Stage 2 engineer-reviewed BOC alignment")
    for row in dimensions:
        if row["edge_type"] == "BOC" and (adjustment := adjustments.get(row["road"])):
            if shifts:
                row["geometry"] = placed(row["geometry"], adjustment, to_grid, to_geo)
                continue
            old = transform(row["geometry"], to_grid, interleaved=False)
            ends = [adjustment.apply(Point(point)).coords[0] for point in (old.coords[0], old.coords[-1])]
            section = LineString(ends)
            row["width_m"] = section.length
            row["width"] = section.length / UNIT_METRES[row["input_unit"]]
            row["geometry"] = transform(section, to_geo, interleaved=False)
    return {road: item.describe() for road, item in adjustments.items()}
