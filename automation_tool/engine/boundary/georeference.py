"""Fit a projective pixel-to-map transform and validate its local alignment."""
import cv2
import numpy as np
from pyproj import CRS, Transformer
from shapely import MultiPoint, Polygon, transform

from engine.boundary.core import BoundaryError, BoundaryZone, finite_number, is_lonlat, validate_polygon

CORNERS = ("top_left", "top_right", "bottom_right", "bottom_left")
MAX_REFERENCE_SPAN_M = 100_000
MAX_RESIDUAL_M = 5
MAX_RESIDUAL_PX = 5


def invalid_reference(message):
    return BoundaryError("invalid_geographic_reference", message)


def reference_points(size: tuple[int, int], reference: dict) -> tuple[str, np.ndarray, np.ndarray]:
    if not isinstance(reference, dict):
        raise invalid_reference("Supply image corners or matched control points.")
    mode = reference.get("mode")
    width, height = size
    if mode == "image_corners":
        corners = reference.get("corners")
        if not isinstance(corners, dict) or any(key not in corners for key in CORNERS):
            raise invalid_reference("Supply all four geographic image corners.")
        if reference.get("confirmed") is not True:
            raise invalid_reference("Confirm that the coordinates correspond to the actual image corners.")
        pixels = [(0, 0), (width - 1, 0), (width - 1, height - 1), (0, height - 1)]
        geographic = [corners[key] for key in CORNERS]
    elif mode == "control_points":
        points = reference.get("points")
        if not isinstance(points, list) or not 4 <= len(points) <= 100:
            raise invalid_reference("Supply between 4 and 100 matched control points.")
        if any(not isinstance(point, dict) for point in points):
            raise invalid_reference("Each match needs a pixel pair and a geographic pair.")
        pixels = [point.get("pixel") for point in points]
        geographic = [point.get("geographic") for point in points]
        if any(not isinstance(pair, (list, tuple)) or len(pair) != 2
               or not all(finite_number(value) for value in pair)
               or not (0 <= pair[0] <= width - 1 and 0 <= pair[1] <= height - 1)
               for pair in pixels):
            raise invalid_reference("Control point pixels must lie inside the oriented image.")
    else:
        raise invalid_reference("Select four image corners or matched control points.")
    if any(not is_lonlat(pair) for pair in geographic):
        raise invalid_reference("Use finite geographic coordinates in longitude/latitude order.")
    if len(set(map(tuple, pixels))) != len(pixels) or len(set(map(tuple, geographic))) != len(geographic):
        raise invalid_reference("Reference points must be unique in both coordinate systems.")
    return mode, np.array(pixels, dtype=float), np.array(geographic, dtype=float)


def georeference(polygons: list[Polygon], size: tuple[int, int],
                 reference: dict) -> tuple[list[BoundaryZone], dict, list[str]]:
    mode, pixels, geographic = reference_points(size, reference)
    lon, lat = geographic.mean(axis=0)
    local = CRS.from_proj4(f"+proj=aeqd +lat_0={lat} +lon_0={lon} +datum=WGS84 +units=m")
    forward = Transformer.from_crs(4326, local, always_xy=True)
    inverse = Transformer.from_crs(local, 4326, always_xy=True)
    mapped = np.column_stack(forward.transform(*geographic.T))
    if not np.isfinite(mapped).all() or np.ptp(geographic[:, 0]) > 180:
        raise invalid_reference("Reference points must describe a local area away from the antimeridian.")
    pixel_scale = np.array(size) - 1
    metric_scale = float(np.ptp(mapped, axis=0).max())
    if not 0 < metric_scale <= MAX_REFERENCE_SPAN_M:
        raise invalid_reference("Reference points must span a local area of at most 100 km per axis.")
    pixel_hull = MultiPoint(pixels).convex_hull
    source = pixels / pixel_scale
    target = mapped / metric_scale
    if (MultiPoint(source).convex_hull.area < .01
            or MultiPoint(target).convex_hull.area < .0001):
        raise invalid_reference("Reference points must be spread across the image and form a geographic area.")
    if mode == "image_corners":
        quad = Polygon(target)
        if not quad.is_valid or not quad.equals(quad.convex_hull):
            raise invalid_reference("The geographic image corners must form a convex quadrilateral in image order.")

    matrix, _ = cv2.findHomography(source, target, method=0)
    if matrix is None or not np.isfinite(matrix).all() or np.linalg.cond(matrix) > 1e8:
        raise invalid_reference("The reference points cannot define a stable projective transform.")

    def apply(points, homography):
        homogeneous = np.column_stack([points, np.ones(len(points))]) @ homography.T
        denominator = homogeneous[:, 2]
        if (not np.isfinite(homogeneous).all() or np.any(abs(denominator) < 1e-8)
                or denominator.min() < 0 < denominator.max()):
            raise BoundaryError("georeferencing_error", "The projective transform is unstable across the reference points or boundary.")
        return homogeneous[:, :2] / denominator[:, None]

    residuals = np.linalg.norm(apply(source, matrix) * metric_scale - mapped, axis=1)
    pixel_residuals = np.linalg.norm(apply(target, np.linalg.inv(matrix)) * pixel_scale - pixels, axis=1)
    if residuals.max() > MAX_RESIDUAL_M or pixel_residuals.max() > MAX_RESIDUAL_PX:
        raise BoundaryError("georeferencing_error", "Control points disagree with a single projective transform. Check the matches.")
    warnings = ["Boundary alignment has not been independently verified."]
    if len(pixels) == 4:
        warnings.append("Four reference points fit the model without independent accuracy checks.")
    if any(not pixel_hull.buffer(1).covers(polygon) for polygon in polygons):
        warnings.append("Part of the boundary lies outside the reference points and is extrapolated.")

    # Check the denominator over all zones so a projective horizon cannot lie between them.
    bounds = MultiPoint([point for polygon in polygons for point in polygon.exterior.coords]).bounds
    x0, y0, x1, y1 = bounds
    footprint = apply(np.array([(x0, y0), (x0, y1), (x1, y0), (x1, y1)]) / pixel_scale, matrix)
    if np.linalg.norm(footprint, axis=1).max() * metric_scale > MAX_REFERENCE_SPAN_M:
        raise BoundaryError("georeferencing_error", "The transformed boundary extends beyond the supported local area.")

    def to_geographic(x, y):
        xy = apply(np.column_stack([x, y]) / pixel_scale, matrix) * metric_scale
        return inverse.transform(*xy.T)

    zones = []
    for polygon in polygons:
        geographic_polygon = transform(polygon, to_geographic, interleaved=False)
        validate_polygon(geographic_polygon)
        zones.append(BoundaryZone(geographic_polygon, {}))
    metadata = {"georeferencing_method": mode, "model": "projective",
                "fit_crs": local.to_string(), "reference_count": len(pixels),
                "rmse_m": float(np.sqrt(np.mean(residuals ** 2))),
                "max_residual_m": float(residuals.max()),
                "max_residual_px": float(pixel_residuals.max()), "requires_user_review": True}
    return zones, metadata, warnings
