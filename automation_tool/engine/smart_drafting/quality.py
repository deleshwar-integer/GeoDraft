"""How far a reference can be trusted. A sharp picture is not an accurate one, so clarity never raises the grade."""
from datetime import date
from pathlib import Path

import numpy as np
import rasterio
from rasterio.errors import RasterioError
from rasterio.features import geometry_mask
from rasterio.warp import transform_geom
from rasterio.windows import Window, from_bounds
from shapely.geometry import mapping, shape

GRADES = ("verified", "usable", "weak", "rejected")
# A reference can only move geometry by itself when its own position is known at least this well.
USABLE_ACCURACY_M = 0.3
COARSE_PIXEL_M = 0.35
OLD_IMAGE_YEARS = 5
MAX_SAMPLE_PIXELS = 4_000_000


def age_years(captured, today: date | None = None) -> float | None:
    try:
        taken = date.fromisoformat(str(captured)[:10])
    except ValueError:
        return None
    return round(((today or date.today()) - taken).days / 365.25, 1)


def surface_conditions(path: Path, corridor) -> dict | None:
    """Share of shadow and vegetation in an image along the roads. ``corridor`` is a WGS84 polygon."""
    try:
        with rasterio.open(path) as image:
            if image.crs is None or image.count < 3:
                return None
            area = shape(transform_geom("EPSG:4326", image.crs, mapping(corridor)))
            whole = Window(0, 0, image.width, image.height)
            window = from_bounds(*area.bounds, transform=image.transform).round_offsets().round_lengths()
            window = window.intersection(whole)
            scale = max(1.0, (window.width * window.height / MAX_SAMPLE_PIXELS) ** 0.5)
            size = max(1, int(window.height / scale)), max(1, int(window.width / scale))
            bands = image.read([1, 2, 3], window=window, out_shape=(3, *size)).astype(float)
            transform = image.window_transform(window) * rasterio.Affine.scale(window.width / size[1], window.height / size[0])
            inside = geometry_mask([mapping(area)], size, transform, invert=True) & bands.any(axis=0)
    except (RasterioError, ValueError, OSError):
        return None
    if inside.sum() < 100:
        return None
    red, green, blue = (band[inside] for band in bands)
    top = float(np.percentile(np.maximum.reduce([red, green, blue]), 99)) or 1.0
    brightness, total = (red + green + blue) / 3 / top, red + green + blue + 1e-6
    vegetation = (2 * green - red - blue) / total > 0.06
    return {"shadow_fraction": round(float(((brightness < 0.22) & ~vegetation).mean()), 3),
            "vegetation_fraction": round(float(vegetation.mean()), 3)}


def grade_imagery(dataset: dict, edges: dict, surface: dict | None, today: date | None = None) -> dict:
    """Quality of imagery and of the edges found in it. Its position is never taken as verified."""
    reasons, grade = [], "weak"
    spacing = dataset.get("pixel_spacing_m")
    pixel = max(spacing) if isinstance(spacing, list) and spacing else dataset.get("native_gsd_m")
    accuracy = dataset.get("horizontal_accuracy_m")
    age = age_years(dataset.get("capture_date"))
    if not dataset.get("road_analysis_allowed"):
        grade = "rejected"
        reasons.append("The provider's terms do not allow measuring roads from this image.")
    if accuracy is None:
        reasons.append("The provider gives no horizontal accuracy, so the position is unverified.")
    elif accuracy > USABLE_ACCURACY_M:
        reasons.append(f"The stated horizontal accuracy is {accuracy:g} m.")
    elif grade != "rejected":
        grade = "usable"
    if pixel is None:
        reasons.append("The pixel size on the ground is unknown.")
    elif pixel > COARSE_PIXEL_M:
        grade = "rejected" if grade == "rejected" else "weak"
        reasons.append(f"One pixel covers {pixel:.2f} m, too coarse to place a curb.")
    if age is None:
        reasons.append("The capture date is unknown.")
    elif age > OLD_IMAGE_YEARS:
        reasons.append(f"The image is {age:g} years old.")
    coverage = edges.get("edge_visibility")
    if coverage is not None and coverage < 0.5:
        grade = "rejected" if grade == "rejected" else "weak"
        reasons.append(f"Road edges are visible along only {coverage:.0%} of the checked length.")
    for name, label in (("shadow_fraction", "Shadow"), ("vegetation_fraction", "Vegetation")):
        if surface and surface[name] > 0.3:
            grade = "rejected" if grade == "rejected" else "weak"
            reasons.append(f"{label} covers {surface[name]:.0%} of the road corridor.")
    return {"grade": grade, "reasons": reasons, "resolution_m": pixel, "horizontal_accuracy_m": accuracy,
            "georeferencing": "stated" if accuracy is not None else "unverified", "age_years": age,
            "capture_date": dataset.get("capture_date"), **edges, **(surface or {})}


def grade_supplied(kind: str, accuracy_m: float | None) -> dict:
    """Quality of a reference the engineer supplied. Only a survey with a stated accuracy counts as verified."""
    reasons = []
    if kind == "survey" and accuracy_m is not None and accuracy_m <= USABLE_ACCURACY_M:
        grade = "verified"
    elif accuracy_m is not None and accuracy_m <= USABLE_ACCURACY_M:
        grade = "usable"
    else:
        grade = "weak"
        reasons.append("No accuracy was given, so the position is unverified." if accuracy_m is None
                       else f"The stated accuracy is {accuracy_m:g} m.")
    return {"grade": grade, "reasons": reasons, "horizontal_accuracy_m": accuracy_m,
            "georeferencing": "stated" if accuracy_m is not None else "unverified", "resolution_m": None, "age_years": None, "capture_date": None}
