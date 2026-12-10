"""Fit and validate review-only circular suggestions."""
from contextlib import nullcontext
from dataclasses import asdict, dataclass
from math import isfinite
from pathlib import Path
from time import perf_counter

import numpy as np
from scipy.optimize import least_squares
from shapely import transform
from shapely.geometry import LineString, Point, mapping
import rasterio
from rasterio.io import MemoryFile

from engine.curve_refinement.geometry import load_candidates
from engine.curve_refinement.imagery import Patch, detect, experimental_snake


@dataclass(frozen=True)
class Config:
    search_buffer_m: float = 4.0
    sample_interval_m: float = .30
    min_radius_m: float = .30
    max_radius_m: float = 30.0
    max_radius_change_m: float = 5.0
    max_tangent_displacement_m: float = 5.0
    max_displacement_m: float = 4.0
    max_residual_m: float = .70
    max_tangency_error_deg: float = 1.0
    min_points: int = 6
    min_coverage: float = .55
    min_confidence: float = .55
    max_gsd_m: float = .65
    clahe: bool = False
    active_contour: bool = False

    def __post_init__(self):
        for field, value in asdict(self).items():
            if field in {"clahe", "active_contour"}:
                if type(value) is not bool:
                    raise ValueError("Image processing switches must be Boolean.")
            elif not isinstance(value, (int, float)) or isinstance(value, bool) or not isfinite(value) or value <= 0:
                raise ValueError(f"{field} must be a positive finite number.")
        if not (self.min_radius_m < self.max_radius_m and self.search_buffer_m <= 15
                and self.sample_interval_m >= .05 and type(self.min_points) is int
                and 4 <= self.min_points <= 100 and self.min_coverage <= 1 and self.min_confidence <= 1):
            raise ValueError("Invalid limits for a local curve refinement.")


def radius_bounds(candidate, config):
    original = candidate.original
    tangent_scale = np.tan(original.sweep / 2)
    unit_shift = candidate.arc(original.radius + 1).line.hausdorff_distance(original.line)
    reach = config.max_tangent_displacement_m / tangent_scale
    delta = min(config.max_radius_change_m, reach, config.max_displacement_m / unit_shift)
    return (max(config.min_radius_m, original.radius - delta),
            min(config.max_radius_m, original.radius + delta, candidate.available / tangent_scale))


def rmse(arc, points):
    return float(np.sqrt(np.mean(arc.distances(points)**2))) if len(points) else None


def fit(candidate, points, config, gsd):
    low, high = radius_bounds(candidate, config)
    if high - low < 1e-5:
        raise ValueError("The two supporting edges leave no feasible radius range.")
    original = candidate.original.radius

    def residual(radius):
        arc = candidate.arc(radius[0])
        return np.r_[arc.distances(points), .12 * (radius[0] - original)]

    opt = least_squares(residual, [np.clip(original, low, high)], bounds=([low], [high]),
                        loss="soft_l1", f_scale=max(.08, gsd * .8), diff_step=.0001)
    if not opt.success:
        raise ValueError("Robust arc fitting did not converge.")
    return candidate.arc(float(opt.x[0]))


def validate(candidate, arc, context, config):
    _, _, boundary, obstacles, tree, _, _ = context
    line = arc.line
    endpoints = arc.points([0, 1])
    movement = endpoints - candidate.original.points([0, 1])
    change = np.linalg.norm(movement, axis=1)
    signed = np.sum(movement * candidate.directions, axis=1)
    displacement = line.hausdorff_distance(candidate.original_line)
    radii = endpoints - arc.center
    supports = np.asarray([list(edge.coords) for edge in candidate.supports])
    directions = supports[:, 1] - supports[:, 0]
    directions /= np.linalg.norm(directions, axis=1)[:, None]
    tangency = float(np.degrees(np.arcsin(np.clip(np.max(np.abs(np.sum(
        radii * directions, axis=1))) / arc.radius, 0, 1))))
    perpendiculars = np.column_stack((-directions[:, 1], directions[:, 0]))
    offset = np.abs(np.sum((endpoints - supports[:, 0]) * perpendiculars, axis=1))
    tangency_valid = tangency <= config.max_tangency_error_deg and bool(np.max(offset) <= .01)
    low, high = radius_bounds(candidate, config)
    failures = []
    if not line.is_valid or not line.is_simple or not (0 < arc.sweep < np.pi):
        failures.append("Invalid arc geometry or orientation.")
    if not boundary.covers(line):
        failures.append("Arc leaves the drafting boundary.")
    if not low - 1e-7 <= arc.radius <= high + 1e-7:
        failures.append("Radius exceeds available straight reach or configured constraints.")
    if max(change) > config.max_tangent_displacement_m + 1e-7 or displacement > config.max_displacement_m + 1e-7:
        failures.append("Arc or tangent displacement exceeds the configured limit.")
    if not tangency_valid:
        failures.append("Arc exceeds the tangent angle or support alignment tolerance.")
    trimmed = line.difference(Point(endpoints[0]).buffer(.15).union(Point(endpoints[1]).buffer(.15)))
    for i in tree.query(trimmed, predicate="intersects"):
        obstacle = obstacles[i]
        # The original may intentionally intersect its replacement in the review overlay.
        if not obstacle.equals(candidate.original_line):
            failures.append("Arc crosses a saved edge, centerline or neighboring arc.")
            break
    return {"geometry_valid": not failures, "tangency_valid": tangency_valid,
            "tangency_error_deg": tangency, "tangent_support_offsets_m": offset.tolist(),
            "validation_failures": failures,
            "tangent_point_displacement_m": change.tolist(), "max_curve_displacement_m": displacement,
            "center_displacement_m": float(np.linalg.norm(np.asarray(arc.center) - candidate.original.center)),
            "proposed_tangent_points_xy": endpoints.tolist(),
            "approach_end_suggestions": [
                {"end": label, "action": "trim" if delta > 0 else "extend" if delta < 0 else "retain",
                 "distance_m": abs(float(delta)), "tangent_xy": point.tolist()}
                for label, delta, point in zip(("start", "end"), signed, endpoints)
            ]}


def geographic_geometry(geom, geographic):
    return mapping(transform(geom, geographic.transform, interleaved=False))


def refine(folder, imagery, config=Config(), *, source=None, export_patches=None, acquire=None,
           refine_evidence=None):
    started = perf_counter()
    context = load_candidates(folder)
    crs, geographic, _, _, _, candidates, skipped = context
    source = source or (Path(imagery).name if imagery else None)
    tags = {}
    if imagery:
        try:
            with rasterio.open(imagery) as dataset:
                tags = dataset.tags()
        except rasterio.errors.RasterioError:
            pass
    windows = acquire(context, config) if acquire else {}
    results = []
    for candidate in candidates.values():
        begin = perf_counter()
        original = candidate.original
        region = candidate.original_line.buffer(config.search_buffer_m)
        record = {
            "curve_id": candidate.id, "junction_id": candidate.junction_id,
            "junction_type": candidate.junction_type, "junction_geometry": geographic_geometry(candidate.node, geographic),
            "projected_crs": crs, "map_crs": "EPSG:4326",
            "original_geometry": geographic_geometry(candidate.original_line, geographic),
            "original_arc": original.describe(), "original_radius_m": original.radius,
            "adjacent_road_edges": [geographic_geometry(line, geographic) for line in candidate.supports],
            "adjacent_straight_directions_xy": candidate.directions.tolist(),
            "geographic_bbox": list(geographic.transform_bounds(*region.bounds)),
            "search_geometry": geographic_geometry(region, geographic),
            "boundary_points": [], "suggested_geometry": None, "suggested_radius_m": None,
            "radius_change_m": None, "original_fit_rmse_m": None, "refined_fit_rmse_m": None,
            "boundary_coverage": 0.0, "confidence_score": 0.0, "geometry_valid": None,
            "tangency_valid": None, "image_resolution_m_per_pixel": None,
            "tangent_point_displacement_m": None, "max_curve_displacement_m": None,
            "boundary_point_count": 0, "reason": None, "status": "failed",
            "requires_manual_qc": True,
            "image_source": source, "image_acquisition_date": next((tags[key] for key in (
                "ACQUISITION_DATE", "acquisition_date", "TIFFTAG_DATETIME") if key in tags), None),
        }
        try:
            if acquire:
                window = windows.get((candidate.junction_id, candidate.id)) or windows[candidate.junction_id]
                if window.error:
                    raise ValueError(window.error)
                record.update(image_acquisition_date=window.capture_date,
                              image_native_resolution_m=window.native_gsd_m,
                              image_capture=window.raster_name)
                raster_context = MemoryFile(window.data, ext=".tif")
            elif imagery:
                raster_context = nullcontext(None)
            else:
                raise ValueError("No permitted georeferenced orthophoto was supplied.")
            with raster_context as raster:
                patch = Patch(raster.name if raster else imagery, region, crs, geographic, config)
            record["imagery"] = patch.metadata
            record["image_resolution_m_per_pixel"] = patch.metadata["resolution_m_per_pixel"]
            if export_patches:
                export_patches(candidate, patch, record)
            points, coverage, contrast, consistency, ambiguous = detect(candidate, patch, config)
            if refine_evidence is not None and len(points) and not ambiguous:
                points, native = refine_evidence(candidate, patch, points)
                coverage *= native["accepted"] / max(1, native["examined"])
                record["native_refinement"] = native
                if native["reason"]:
                    raise ValueError(native["reason"])
            record.update(boundary_points=[geographic.transform(*p) for p in points],
                          boundary_point_count=len(points), boundary_coverage=coverage,
                          contrast=contrast, point_consistency=consistency, competing_contours=ambiguous)
            record["original_fit_rmse_m"] = rmse(original, points)
            if len(points) < config.min_points or coverage < config.min_coverage:
                raise ValueError("Insufficient continuous curb evidence along the original curve.")
            record["status"] = "uncertain"
            arc = fit(candidate, points, config, patch.gsd)
            record.update(validate(candidate, arc, context, config))
            error = rmse(arc, points)
            residual_limit = min(config.max_residual_m, max(.18, 1.5 * patch.gsd))
            score = (.38*coverage + .24*np.exp(-error/residual_limit) +
                     .18*min(contrast/40, 1) + .20*consistency)
            score *= float(record["geometry_valid"]) * (.55 if ambiguous else 1)
            record.update(fitted_radius_m=arc.radius, refined_fit_rmse_m=error, confidence_score=float(score),
                          fitting_residual_limit_m=residual_limit)
            if config.active_contour:
                record["active_contour"] = compare_snake(candidate, patch, points, context, config)
            if not record["geometry_valid"]:
                raise ValueError(" ".join(record["validation_failures"]))
            if ambiguous or score < config.min_confidence:
                raise ValueError("Competing or inconsistent curb evidence requires review.")
            if error > residual_limit:
                record["possible_non_circular_boundary"] = True
                raise ValueError("The detected boundary poorly fits a constrained circular arc.")
            if (abs(arc.radius - original.radius) < max(.08, patch.gsd*.3)
                    or record["original_fit_rmse_m"] - error < max(.04, patch.gsd*.25)):
                record.update(status="retained", reason="No measurable improvement at this resolution.")
            else:
                record.update(status="suggested", suggested_radius_m=arc.radius,
                              radius_change_m=arc.radius - original.radius, suggested_arc=arc.describe(),
                              suggested_geometry=geographic_geometry(arc.line, geographic),
                              change="increase" if arc.radius > original.radius else "decrease")
        except (ValueError, rasterio.errors.RasterioError) as error:
            record["reason"] = str(error) if isinstance(error, ValueError) else "Could not read the orthophoto window."
        record["processing_time_s"] = round(perf_counter() - begin, 4)
        results.append(record)
    return {
        "schema_version": 1, "projected_crs": crs, "map_crs": "EPSG:4326",
        "quality": "Imagery-based estimates. Confidence is a heuristic evidence score.",
        "config": asdict(config), "processing_time_s": round(perf_counter() - started, 4),
        "summary": {"total_existing_curves": len(candidates) + len(skipped),
                    "eligible_curves": len(candidates),
                    "successfully_processed": sum(item["status"] != "failed" for item in results),
                    "curves_with_imagery": sum("imagery" in item for item in results),
                    "suggested_refinements": sum(item["status"] == "suggested" for item in results),
                    "retained": sum(item["status"] == "retained" for item in results),
                    "failed_detections": sum(item["status"] == "failed" for item in results),
                    "low_confidence": sum(item["status"] == "uncertain" for item in results)},
        "imagery_mode": "automatic" if acquire else "manual" if imagery else "none",
        "image_source": source,
        "curves": results, "ineligible_curves": skipped,
    }


def compare_snake(candidate, patch, points, context, config):
    try:
        snake = experimental_snake(candidate, patch, config)
        line = LineString(snake)
        if not line.is_simple or not context[2].covers(line):
            raise ValueError("Experimental contour has invalid geometry.")
        _, _, _, obstacles, tree, _, _ = context
        trimmed = line.difference(Point(snake[0]).buffer(.15).union(Point(snake[-1]).buffer(.15)))
        if any(not obstacles[i].equals(candidate.original_line)
               for i in tree.query(trimmed, predicate="intersects")):
            raise ValueError("Experimental contour crosses existing road geometry.")
        arc = fit(candidate, snake, config, patch.gsd)
        checks = validate(candidate, arc, context, config)
        return {"contour_geometry": geographic_geometry(line, context[1]),
                "arc_geometry": geographic_geometry(arc.line, context[1]) if checks["geometry_valid"] else None,
                "fit_rmse_m": rmse(arc, points), **checks}
    except ValueError as error:
        return {"reason": str(error)}
