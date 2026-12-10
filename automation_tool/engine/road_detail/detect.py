"""Trace supported intensity edges near a modeled road edge in metre coordinates."""
import cv2
import numpy as np
from shapely import get_coordinates, line_interpolate_point
from shapely.geometry import LineString

from engine.road_detail.imagery import affine_xy


def image_gradients(rgb, valid):
    lab = cv2.cvtColor(np.ascontiguousarray(rgb.transpose(1, 2, 0)), cv2.COLOR_RGB2LAB)
    smoothed = cv2.GaussianBlur(lab.astype(np.float32), (3, 3), 0.65)
    gx = cv2.Sobel(smoothed, cv2.CV_32F, 1, 0, scale=0.125)
    gy = cv2.Sobel(smoothed, cv2.CV_32F, 0, 1, scale=0.125)
    mask = cv2.erode(valid.astype(np.uint8), np.ones((5, 5), dtype=np.uint8),
                     borderType=cv2.BORDER_CONSTANT, borderValue=0)
    return gx, gy, mask


def edge_samples(line, gradients, world_to_raster, inverse_affine, pixel_m, search_m):
    """Sample lateral profiles at native pixel spacing and select a continuous ridge."""
    step = max(pixel_m)
    count = int(np.ceil(line.length / step)) + 1
    if not 3 <= count < 32767:
        return None
    distances = np.linspace(0, line.length, count)
    points = get_coordinates(line_interpolate_point(line, distances))
    tangent = np.gradient(points, axis=0)
    norms = np.linalg.norm(tangent, axis=1)
    if np.any(norms == 0):
        return None
    normals = np.column_stack((-tangent[:, 1], tangent[:, 0])) / norms[:, None]
    offsets = np.linspace(-search_m, search_m, 2 * min(128, int(np.ceil(search_m / step))) + 1)
    samples = points[:, None, :] + offsets[None, :, None] * normals[:, None, :]

    def pixels(metric):
        x, y = world_to_raster.transform(metric[..., 0], metric[..., 1], errcheck=True)
        # Inverse affine coordinates address pixel corners. OpenCV indexes pixel centers.
        col, row = affine_xy(inverse_affine, x, y)
        return (col - 0.5).astype(np.float32), (row - 0.5).astype(np.float32)

    col, row = pixels(samples)
    off_col, off_row = pixels(points + normals * step)
    base_col, base_row = pixels(points)
    direction = np.column_stack((off_col - base_col, off_row - base_row))
    direction /= np.linalg.norm(direction, axis=1)[:, None]
    gx, gy, valid = gradients
    gx = cv2.remap(gx, col, row, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    gy = cv2.remap(gy, col, row, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT)
    good = cv2.remap(valid, col, row, cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT) > 0
    gradient = gx * direction[:, None, 0, None] + gy * direction[:, None, 1, None]
    response = np.linalg.norm(gradient, axis=2)
    response[~good] = 0
    scores = np.minimum(response, 45) - 3 * (offsets / search_m) ** 2

    # Follow one ridge with a penalty for changing lateral offset between samples.
    path = np.empty(count, dtype=np.int32)
    previous = scores[0].copy()
    choices = np.empty(scores.shape, dtype=np.int8)
    shifts = np.arange(-2, 3)
    indices = np.arange(offsets.size)
    predecessors = indices[None, :] + shifts[:, None]
    allowed = (predecessors >= 0) & (predecessors < offsets.size)
    predecessors = predecessors.clip(0, offsets.size - 1)
    for index in range(1, count):
        ranked = np.where(allowed, previous[predecessors] - 3 * np.abs(shifts[:, None]), -np.inf)
        best = ranked.argmax(axis=0)
        choices[index] = shifts[best]
        previous = scores[index] + ranked[best, indices]
    path[-1] = previous.argmax()
    for index in range(count - 1, 0, -1):
        path[index - 1] = path[index] + choices[index, path[index]]

    rows = np.arange(count)
    interior = (path > 0) & (path < offsets.size - 1)
    strength = response[rows, path]
    # A three-sample parabola estimates the local gradient peak between pixels.
    left = response[rows, (path - 1).clip(0)]
    right = response[rows, (path + 1).clip(max=offsets.size - 1)]
    curvature = left - 2 * strength + right
    eligible = interior & (strength >= left) & (strength >= right) & (curvature < -1e-6)
    fraction = np.divide(0.5 * (left - right), curvature, out=np.zeros(count), where=eligible)
    lateral = offsets[path] + fraction.clip(-0.5, 0.5) * (offsets[1] - offsets[0])
    selected = points + lateral[:, None] * normals
    supported = good[rows, path] & interior & (strength >= 10)
    return distances, selected, lateral, strength, supported


def evidence_segments(result, minimum_m=3):
    if result is None:
        return
    distances, points, lateral, strength, supported = result
    breaks = np.flatnonzero(np.diff(np.r_[False, supported, False]))
    for start, end in breaks.reshape(-1, 2):
        if distances[end - 1] - distances[start] < minimum_m:
            continue
        line = LineString(points[start:end])
        if line.is_valid and line.is_simple and line.length > 0:
            yield line, {
                "samples": end - start,
                "median_contrast": round(float(np.median(strength[start:end])), 2),
                "median_shift_m": round(float(np.median(np.abs(lateral[start:end]))), 3),
                "status": "requires_review",
            }
