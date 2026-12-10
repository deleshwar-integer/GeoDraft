"""Estimate a single fixed-width BOC translation per road from two curb edges."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from math import ceil, isfinite

import cv2
import numpy as np
from pyproj import CRS, Transformer
from rasterio.errors import RasterioError
from rasterio.io import MemoryFile
from scipy.optimize import least_squares
from shapely import STRtree, transform
from shapely.geometry import LineString, Point, box, shape
from shapely.ops import unary_union

from engine.boc.alignment import MAX_FIXED_SHIFT_M, axes_by_road, edge_offsets
from engine.curve_refinement.automatic_imagery import download_window
from engine.curve_refinement.imagery import Patch
from engine.curve_refinement.service import Config
from engine.road_detail.providers import NAIP_AREA

MAX_GSD_M = .65
MIN_SECTIONS = 4


@dataclass(frozen=True)
class Station:
    part: int
    center: np.ndarray
    tangent: np.ndarray
    normal: np.ndarray
    signed_edges: tuple
    region: object


def sample_stations(lines, edges, boundary, other_roads, other_index):
    sections = []
    for index, line in enumerate(lines):
        margin = 5.0
        if line.length < 2*margin + 9:
            continue
        count = min(28, max(5, ceil((line.length - 2*margin)/9)))
        for station in np.linspace(margin, line.length - margin, count):
            center = np.asarray(line.interpolate(station).coords[0])
            before = np.asarray(line.interpolate(station-3).coords[0])
            after = np.asarray(line.interpolate(station+3).coords[0])
            tangent = after-before
            span = np.linalg.norm(tangent)
            if span < 5.85:
                continue
            tangent /= span
            normal = np.array([-tangent[1], tangent[0]])
            try:
                right, left = edge_offsets(edges, center, normal)
            except ValueError:
                continue
            # Skip intersections, intersections with ramps, and clipped curb returns.
            nearby = Point(center).buffer(max(right, left) + 5)
            if any(other_roads[i].distance(Point(center)) < max(right, left) + 4
                   for i in other_index.query(nearby, predicate="intersects")):
                continue
            pair = (-right, left)
            if not all(boundary.covers(Point(center+side*normal)) for side in pair):
                continue
            # 3 m longitudinal support, with native raster context beyond the outer sample.
            region = LineString([center-right*normal, center+left*normal]).buffer(MAX_FIXED_SHIFT_M + 2.4)
            sections.append(Station(index, center, tangent, normal, pair, region))
    if len(sections) > 18:
        indices = np.linspace(0, len(sections)-1, 18).round().astype(int)
        sections = [sections[index] for index in indices]
    return sections


def raster_sample(array, pixels, interpolation):
    shape = pixels.shape[:-1]
    xy = pixels.reshape(-1, 2).astype(np.float32)
    value = cv2.remap(array, xy[:, 0:1], xy[:, 1:2], interpolation)
    return value.reshape(*shape, *array.shape[2:])


def paired_edge(station, patch):
    gsd = patch.gsd
    sample_step = max(.06, gsd*.50)
    delta = np.linspace(-MAX_FIXED_SHIFT_M, MAX_FIXED_SHIFT_M, ceil(2*MAX_FIXED_SHIFT_M/sample_step)+1)
    lateral = np.asarray(station.signed_edges)[:, None, None] + delta[None, :, None]
    along = np.linspace(-1.5, 1.5, 5)
    points = (station.center + lateral[..., None]*station.normal +
              along[None, None, :, None]*station.tangent)
    shape = points.shape
    pixels = patch.pixels(points.reshape(-1, 2)).reshape(shape)
    normals = patch.pixels((points+station.normal).reshape(-1, 2)).reshape(shape) - pixels
    normals /= np.linalg.norm(normals, axis=-1, keepdims=True)

    def flanks(offset):
        direction = np.asarray([-1, 1])[:, None, None, None] * station.normal
        inside = patch.pixels((points-offset*direction).reshape(-1, 2)).reshape(shape)
        outside = patch.pixels((points+offset*direction).reshape(-1, 2)).reshape(shape)
        lab_inside = raster_sample(patch.lab, inside, cv2.INTER_LINEAR).astype(float)
        lab_outside = raster_sample(patch.lab, outside, cv2.INTER_LINEAR).astype(float)
        return inside, outside, np.linalg.norm(lab_inside-lab_outside, axis=-1)

    inside, outside, contrast = flanks(max(.42, gsd))
    _, _, step_contrast = flanks(max(.10, .50*gsd))
    valid = patch.valid.astype(np.uint8)
    mask = np.ones(contrast.shape, dtype=bool)
    for coords in (pixels, inside, outside):
        mask &= raster_sample(valid, coords, cv2.INTER_NEAREST).astype(bool)
    gx = raster_sample(patch.gx, pixels, cv2.INTER_LINEAR)
    gy = raster_sample(patch.gy, pixels, cv2.INTER_LINEAR)
    directional = np.abs(gx*normals[..., 0] + gy*normals[..., 1])
    alignment = directional / np.maximum(np.hypot(gx, gy), 1)
    usable = mask & (directional >= 20) & (alignment >= .65) & (contrast >= 10)
    evidence = np.where(usable, .45*np.minimum(directional/160, 1) +
                        .30*np.minimum(step_contrast/36, 1) + .25*np.minimum(contrast/48, 1), 0)
    side_score = np.median(evidence, axis=2)
    score = np.min(side_score, axis=0)
    index = int(np.argmax(score))
    if score[index] < .23:
        return None
    competing = score[np.abs(delta-delta[index]) > max(.65, 1.5*gsd)]
    if len(competing) and competing.max() >= score[index]*.93:
        return None
    return float(delta[index]), float(score[index]), gsd


def estimate_road(samples, count, parts):
    quality = {"stations_sampled": count, "stations_paired": len(samples),
               "coverage": len(samples)/count if count else 0.0}
    if len(samples) < MIN_SECTIONS or len(samples) < .50*count:
        return {"status": "uncertain", **quality, "reason": "Too few stations with clear evidence on both curb sides."}
    if parts - {station.part for station, _ in samples}:
        return {"status": "uncertain", **quality, "reason": "A separate road section lacks usable imagery evidence."}
    normals = np.asarray([station.normal for station, _ in samples])
    shifts, confidence, gsds = np.array([item for _, item in samples]).T
    _, spread, directions = np.linalg.svd(normals, full_matrices=False)
    gsd = float(np.median(gsds))
    tolerance = max(.22, gsd*.75)
    if spread[-1] < .18*spread[0]:
        axis = directions[0]
        vector = np.median(shifts/(normals @ axis))*axis
    else:
        solved = least_squares(lambda point: (normals @ point-shifts)*np.sqrt(confidence),
                               np.zeros(2), loss="soft_l1", f_scale=tolerance/2)
        vector = solved.x
    residual = np.abs(normals @ vector-shifts)
    inliers = int(np.count_nonzero(residual <= tolerance))
    norm = float(np.linalg.norm(vector))
    quality.update(gsd_m=gsd, stations_consistent=inliers, median_residual_m=float(np.median(residual)),
                   evidence_score=float(np.median(confidence)))
    if inliers < max(MIN_SECTIONS, ceil(.75*len(samples))) or norm > MAX_FIXED_SHIFT_M:
        return {"status": "uncertain", **quality, "reason": "The two curb edges do not support one consistent road shift."}
    if norm < max(.14, .55*gsd):
        return {"status": "retained", **quality, "reason": "The BOC is already aligned within the imagery tolerance."}
    if not isfinite(norm):
        raise ValueError("Could not calculate a finite road shift.")
    return {"status": "shifted", **quality, "shift_xy_m": vector.tolist(), "shift_m": norm}


def registered_windows(sections, crs, geo):
    """Fetch small native NAIP windows shared by neighboring stations."""
    zone = CRS.from_user_input(crs).to_epsg()
    if zone is None:
        return {}
    groups = defaultdict(list)
    for items in sections.values():
        for item in items:
            if NAIP_AREA.covers(box(*geo.transform_bounds(*item.region.bounds))):
                key = tuple(np.floor(item.center/180).astype(int))
                groups[key].append(item)
    # Keep remote work bounded for larger DAs. A locally supplied raster covers arbitrary extents.
    if len(groups) > 64:
        raise ValueError("This DA needs more than 64 native NAIP windows. Use a permitted GeoTIFF for full-area alignment.")
    with ThreadPoolExecutor(max_workers=6) as pool:
        jobs = [(items, pool.submit(download_window, unary_union([item.region for item in items]).bounds,
                                    zone, MAX_GSD_M, max_side=900)) for items in groups.values()]
        return {id(item): job.result() for items, job in jobs for item in items}


def detect_road_shifts(data, imagery):
    crs = data["crs"]
    geographic = Transformer.from_crs(crs, 4326, always_xy=True)
    project = Transformer.from_crs(4326, crs, always_xy=True).transform
    boundary = transform(unary_union([shape(item["geometry"]) for item in data["boundary"]["features"]]),
                         project, interleaved=False)
    axes, edges = [axes_by_road([{"road": feature["properties"]["road"],
                                 "geometry": shape(feature["geometry"])}
                                 for feature in data[key]["features"]
                                 if feature["properties"].get("position_status") != "reviewed_with_controls"], crs)
                   for key in ("centerlines", "edges")]
    surveyed = {feature["properties"]["road"] for feature in data["edges"]["features"]
                if feature["properties"].get("position_status") == "reviewed_with_controls"}
    plan = {}
    for road, lines in axes.items():
        if road in surveyed:
            continue
        others = [line for name, values in axes.items() if name != road for line in values]
        plan[road] = sample_stations(lines, edges.get(road, ()), boundary, others, STRtree(others))
    windows = registered_windows(plan, crs, geographic) if not imagery else {}
    config = Config(max_gsd_m=MAX_GSD_M)
    results = {}
    for road in axes:
        if road in surveyed:
            results[road] = {"status": "retained", "reason": "This road has surveyed BOC controls."}
            continue
        sections = plan[road]
        paired = []
        imagery_errors = []
        for station in sections:
            try:
                if imagery:
                    patch = Patch(imagery, station.region, crs, geographic, config)
                else:
                    window = windows.get(id(station))
                    if not window or window.error:
                        raise ValueError(window.error if window else
                                         "No automatic native NAIP imagery for this station.")
                    with MemoryFile(window.data, ext=".tif") as memory:
                        patch = Patch(memory.name, station.region, crs, geographic, config)
                candidate = paired_edge(station, patch)
                if candidate:
                    paired.append((station, candidate))
            except ValueError as error:
                imagery_errors.append(str(error))
            except RasterioError:
                imagery_errors.append("Could not read a native-resolution imagery window.")
        results[road] = estimate_road(paired, len(sections), {station.part for station in sections})
        if imagery_errors:
            reasons = list(dict.fromkeys(imagery_errors))
            results[road]["imagery_notes"] = reasons[:4]
    summary = {kind: sum(value["status"] == kind for value in results.values())
               for kind in ("shifted", "retained", "uncertain")}
    report_source = "Engineer-supplied orthophoto" if imagery else "USGS National Map / USDA NAIP"
    return {"source": report_source, "summary": summary, "roads": results}
