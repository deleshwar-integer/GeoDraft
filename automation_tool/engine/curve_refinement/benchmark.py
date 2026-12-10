"""Measure curve errors against independently reviewed WGS84 LineStrings."""
from statistics import mean, median

import numpy as np
from pyproj import Transformer
from shapely import distance, line_interpolate_point, transform
from shapely.geometry import shape


def line_rmse(candidate, reference):
    """Symmetric sampled discrepancy in the engineering CRS, in metres."""
    fractions = np.linspace(0, 1, 101)
    a = distance(line_interpolate_point(candidate, fractions, normalized=True), reference)
    b = distance(line_interpolate_point(reference, fractions, normalized=True), candidate)
    return float(np.sqrt(np.mean(np.r_[a, b]**2)))


def evaluate(report, references, tolerance_m=.10):
    if not np.isfinite(tolerance_m) or tolerance_m < 0:
        raise ValueError("The improvement tolerance must be finite and non-negative.")
    if not isinstance(references, dict) or not references:
        raise ValueError("Supply independently reviewed reference geometry by curve ID.")
    project = Transformer.from_crs(4326, report["projected_crs"], always_xy=True).transform
    samples = []
    for row in report["curves"]:
        key = row["curve_id"]
        if key not in references:
            continue
        evidence = references[key]
        reference = shape(evidence["geometry"])
        if reference.geom_type != "LineString" or reference.is_empty or not reference.is_valid:
            raise ValueError(f"{key} requires a valid WGS84 reference LineString.")
        reference = transform(reference, project, interleaved=False)
        base = transform(shape(row["original_geometry"]), project, interleaved=False)
        suggestion = row.get("suggested_geometry")
        result = transform(shape(suggestion), project, interleaved=False) if suggestion else base
        original_error = line_rmse(base, reference)
        final_error = line_rmse(result, reference)
        ref_radius = evidence.get("radius_m")
        base_radius = row["original_radius_m"]
        final_radius = row.get("suggested_radius_m") if suggestion else base_radius
        manual = evidence.get("manual_seconds")
        assisted = evidence.get("assisted_seconds")
        samples.append({
            "curve_id": key, "stratum": evidence.get("stratum"), "status": row["status"],
            "original_geometry_rmse_m": original_error, "final_geometry_rmse_m": final_error,
            "improved": original_error - final_error > tolerance_m,
            "worsened": final_error - original_error > tolerance_m,
            "original_radius_error_m": abs(base_radius-ref_radius) if ref_radius is not None else None,
            "final_radius_error_m": abs(final_radius-ref_radius) if ref_radius is not None else None,
            "review_time_saved_s": manual-assisted if manual is not None and assisted is not None else None,
            "processing_time_s": row["processing_time_s"],
        })
    if not samples:
        raise ValueError("The reference file has no matching eligible curve IDs.")

    def average_valid(field):
        items = [row[field] for row in samples if row[field] is not None]
        return mean(items) if items else None

    count = len(samples)
    suggestions = sum(row["status"] == "suggested" for row in samples)
    return {
        "sample_count": count, "tolerance_m": tolerance_m, "suggestions": suggestions,
        "original_geometry_rmse_mean_m": average_valid("original_geometry_rmse_m"),
        "final_geometry_rmse_mean_m": average_valid("final_geometry_rmse_m"),
        "original_radius_error_mean_m": average_valid("original_radius_error_m"),
        "final_radius_error_mean_m": average_valid("final_radius_error_m"),
        "improved_fraction": sum(row["improved"] for row in samples) / count,
        "worsened_fraction_of_suggestions": (
            sum(row["worsened"] for row in samples) / suggestions if suggestions else None),
        "failure_fraction": sum(row["status"] == "failed" for row in samples) / count,
        "uncertain_fraction": sum(row["status"] == "uncertain" for row in samples) / count,
        "mean_review_time_saved_s": average_valid("review_time_saved_s"),
        "timed_review_count": sum(row["review_time_saved_s"] is not None for row in samples),
        "median_processing_time_s": median(row["processing_time_s"] for row in samples),
        "curves": samples,
    }
