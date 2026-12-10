"""Unwrap registered native raster windows along modeled BOC road axes."""
from dataclasses import dataclass
from math import ceil

import cv2
import numpy as np
from pyproj import Transformer
from shapely import STRtree, transform
from shapely.geometry import Point, box, shape
from shapely.ops import unary_union

from engine.boc.alignment import axes_by_road, edge_offsets
from engine.imagery_reference.native import NativePatch
from engine.road_detail.imagery import affine_xy

SEARCH_M = 3.5
CORE_M = 90
OVERLAP_M = 8


@dataclass
class RoadWindow:
    id: str
    road: str
    part: int
    line: object
    edges: list
    start: float
    end: float
    boundary: object
    nearby_roads: list
    index: object
    search_m: float = SEARCH_M
    allow_curved_approach: bool = False


@dataclass
class Strip:
    window: RoadWindow
    image: np.ndarray
    valid: np.ndarray
    stations: np.ndarray
    offsets: np.ndarray
    centers: np.ndarray
    normals: np.ndarray
    expected: np.ndarray
    evidence_columns: np.ndarray
    gsd: float
    metadata: dict
    native: NativePatch | None = None
    ndvi: np.ndarray | None = None

    def ground(self, column, offset):
        return self.centers[column] + offset * self.normals[column]


def project_boundary(data, crs):
    project = Transformer.from_crs(4326, crs, always_xy=True)
    area = unary_union([shape(item["geometry"]) for item in data["boundary"]["features"]])
    return transform(area, project.transform, interleaved=False)


def plan_windows(data, crs, search_m=SEARCH_M):
    area = project_boundary(data, crs)
    surveyed = {feature["properties"]["road"] for feature in data["edges"]["features"]
                if feature["properties"].get("position_status") == "reviewed_with_controls"}
    collections = [axes_by_road([{"road": item["properties"]["road"],
                                 "geometry": shape(item["geometry"])} for item in data[key]["features"]
                                if item["properties"].get("position_status") != "reviewed_with_controls"], crs)
                   for key in ("centerlines", "edges")]
    axes, edges = collections
    plans, excluded = [], []
    for sequence, (road, parts) in enumerate(sorted(axes.items()), 1):
        if road in surveyed or road not in edges:
            excluded.append({"road_id": road, "reason": "Survey-controlled BOC or incomplete modeled curb geometry."})
            continue
        nearby = [line for name, lines in axes.items() if name != road for line in lines]
        index = STRtree(nearby)
        for part, axis in enumerate(parts):
            if axis.length < 13:
                excluded.append({"road_id": road, "reason": "Road approach is too short for independent curb evidence."})
                continue
            count = ceil(round(axis.length, 5) / CORE_M)
            for number in range(count):
                start, end = axis.length*number/count, axis.length*(number+1)/count
                plans.append(RoadWindow(f"r{sequence}-p{part+1}-s{number+1}", road, part, axis,
                                        edges[road], start, end, area, nearby, index, search_m))
    return plans, excluded


def frames(line, stations):
    centers = np.asarray([line.interpolate(s).coords[0][:2] for s in stations])
    a = np.asarray([line.interpolate(max(0, s-.8)).coords[0][:2] for s in stations])
    b = np.asarray([line.interpolate(min(line.length, s+.8)).coords[0][:2] for s in stations])
    directions = b - a
    lengths = np.linalg.norm(directions, axis=1)
    directions /= np.maximum(lengths, 1e-7)[:, None]
    return centers, np.column_stack((-directions[:, 1], directions[:, 0])), lengths


def expected_offsets(plan, stations, centers, normals, lengths):
    result = np.full((len(stations), 2), np.nan)
    for i, (station, center, normal, tangent_length) in enumerate(zip(stations, centers, normals, lengths)):
        minimum_chord = 1.25 if plan.allow_curved_approach else 1.45
        if min(station, plan.line.length-station) < 4 or tangent_length < minimum_chord:
            continue
        try:
            right, left = edge_offsets(plan.edges, center, normal)
        except ValueError:
            continue
        point = Point(center)
        gap = max(left, right) + 4
        close = plan.index.query(point.buffer(gap), predicate="intersects")
        if any(plan.nearby_roads[idx].distance(point) < gap for idx in close):
            continue
        if not all(plan.boundary.covers(Point(center + distance*normal)) for distance in (-right, left)):
            continue
        result[i] = (-right, left)
    return result


def unwrap(plan, source, metric, to_geo, cells, *, retain_native=False):
    start, end = max(0, plan.start-OVERLAP_M), min(plan.line.length, plan.end+OVERLAP_M)
    checks = np.linspace(start, end, ceil((end-start)/.75)+1)
    plan_frames = frames(plan.line, checks)
    expected = expected_offsets(plan, checks, *plan_frames)
    usable = np.isfinite(expected).all(axis=1)
    if usable.sum() < 5:
        raise ValueError("Too few modeled straight approaches with two usable BOC sides.")
    low = np.nanmin(expected[:, 0])-plan.search_m-1.8
    high = np.nanmax(expected[:, 1])+plan.search_m+1.8
    centers, normals, _ = plan_frames
    rows = np.vstack((centers + low*normals, centers + high*normals))
    bounds = (rows[:, 0].min() - 1.5, rows[:, 1].min() - 1.5,
              rows[:, 0].max() + 1.5, rows[:, 1].max() + 1.5)
    rgb, mask, affine, raster_crs, gsd, metadata = source.read(bounds, metric, to_geo, plan.id)
    ndvi = metadata.pop("_native_ndvi", None)
    if gsd > .70:
        raise ValueError(f"Native imagery is {gsd:.2f} m/px. Supply a finer orthophoto for curb detection.")
    resolution = max(gsd, .05)
    columns, height = ceil((end-start)/resolution)+1, ceil((high-low)/resolution)+1
    if columns*height > 2_500_000:
        raise ValueError("This road strip exceeds the native working-window limit.")
    stations, offsets = np.linspace(start, end, columns), np.linspace(low, high, height)
    centers, normals, _ = frames(plan.line, stations)
    ground = centers[None, :, :] + offsets[:, None, None]*normals[None, :, :]
    project = Transformer.from_crs(metric, raster_crs, always_xy=True)
    x, y = project.transform(ground[..., 0], ground[..., 1])
    column, row = affine_xy(~affine, x, y)
    px, py = (column-.5).astype(np.float32), (row-.5).astype(np.float32)
    image = cv2.remap(np.moveaxis(rgb, 0, -1), px, py, cv2.INTER_LINEAR)
    valid = cv2.remap(mask.astype(np.uint8), px, py, cv2.INTER_NEAREST).astype(bool)
    if ndvi is not None and retain_native:
        ndvi = cv2.remap(ndvi, px, py, cv2.INTER_NEAREST, borderValue=float("nan"))
    else:
        ndvi = None
    indices = np.abs(stations[:, None] - checks[None, :]).argmin(axis=1)
    modeled = expected[indices]
    evidence_columns = np.unique(np.abs(stations[None, :] - checks[:, None]).argmin(axis=1))
    modeled[evidence_columns] = expected_offsets(
        plan, stations[evidence_columns], centers[evidence_columns], normals[evidence_columns],
        frames(plan.line, stations[evidence_columns])[2])
    patch = box(*bounds)
    metadata.update({
        "engineering_crs": str(metric), "strip_shape": [height, columns],
        "station_range_m": [start, end], "offset_range_m": [low, high],
        "station_step_m": float(stations[1]-stations[0]),
        "offset_step_m": float(offsets[1]-offsets[0]),
        "grid_ids": [cell["id"] for cell in cells if patch.intersects(box(*cell["projected_bounds"]))],
        "inverse": {"centers_xy": centers.tolist(), "normals_xy": normals.tolist()},
    })
    native = (NativePatch(plan.id, np.moveaxis(rgb, 0, -1), mask, affine, raster_crs, gsd, metadata)
              if retain_native else None)
    return Strip(plan, image, valid, stations, offsets, centers, normals, modeled, evidence_columns, gsd, metadata,
                 native, ndvi)
