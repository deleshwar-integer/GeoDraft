"""Decode oriented rasters and detect closed red outlines in pixel space."""
from dataclasses import dataclass
from io import BytesIO

import cv2
import numpy as np
from PIL import Image, ImageOps
from shapely.geometry import Polygon

from engine.boundary.core import BoundaryError

MAX_PIXELS = 12_000_000


@dataclass(frozen=True)
class DetectionSettings:
    low_red_end: int = 10
    high_red_start: int = 170
    minimum_saturation: int = 100
    minimum_value: int = 70
    closing_size: int = 3
    minimum_area: float = 64
    simplify_pixels: float = 1


def decode_image(content: bytes, kind: str) -> Image.Image:
    try:
        with Image.open(BytesIO(content), formats=[kind]) as image:
            if image.width * image.height > MAX_PIXELS or min(image.size) < 2:
                raise BoundaryError("invalid_image_size", "Image must have at least 2 pixels on each side and at most 12 megapixels.")
            if getattr(image, "n_frames", 1) != 1:
                raise BoundaryError("invalid_image", "Upload a single-frame JPEG or PNG.")
            oriented = ImageOps.exif_transpose(image).convert("RGBA")
            background = Image.new("RGBA", oriented.size, "white")
            return Image.alpha_composite(background, oriented).convert("RGB")
    except Image.DecompressionBombError as exc:
        raise BoundaryError("invalid_image_size", "Image exceeds the 12 megapixel limit.") from exc
    except (OSError, ValueError, SyntaxError) as exc:
        if isinstance(exc, BoundaryError):
            raise
        raise BoundaryError("invalid_image", "The JPEG or PNG could not be decoded.") from exc


def detect_boundaries(image: Image.Image, settings: DetectionSettings = DetectionSettings()) -> list[Polygon]:
    hsv = cv2.cvtColor(np.asarray(image), cv2.COLOR_RGB2HSV)
    sat, value = settings.minimum_saturation, settings.minimum_value
    low = cv2.inRange(hsv, (0, sat, value), (settings.low_red_end, 255, 255))
    high = cv2.inRange(hsv, (settings.high_red_start, sat, value), (179, 255, 255))
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (settings.closing_size,) * 2)
    mask = cv2.morphologyEx(low | high, cv2.MORPH_CLOSE, kernel)
    contours, hierarchy = cv2.findContours(mask, cv2.RETR_TREE, cv2.CHAIN_APPROX_SIMPLE)
    if hierarchy is None:
        raise BoundaryError("boundary_not_detected", "No closed red boundary was detected in the image.")

    # Inner contour of each red outline traces enclosed background pixels.
    # A nested closed outline cuts a hole. Further nesting can form an island.
    tree = hierarchy[0]
    enclosed = {}
    for index, contour in enumerate(contours):
        depth = 0
        parent = tree[index][3]
        while parent != -1:
            depth += 1
            parent = tree[parent][3]
        if depth % 2 and cv2.contourArea(contour) >= settings.minimum_area:
            enclosed[index] = depth
    polygons = []
    holes_by_shell = {}
    for index, depth in enclosed.items():
        if depth % 4 == 3:
            shell = tree[tree[index][3]][3]
            holes_by_shell.setdefault(shell, []).append(index)

    def outline(index):
        return contours[index].reshape(-1, 2)

    for index, depth in enclosed.items():
        if depth % 4 != 1:
            continue
        polygon = Polygon(outline(index), [outline(i) for i in holes_by_shell.get(index, [])])
        if not polygon.is_valid:
            raise BoundaryError("ambiguous_boundary", "Detected red outlines intersect or touch. Clean up the markings and retry.")
        polygons.append(polygon.simplify(settings.simplify_pixels, preserve_topology=True))
    if not polygons:
        raise BoundaryError("boundary_not_detected", "No closed red boundary was detected in the image.")
    return sorted(polygons, key=lambda polygon: (polygon.bounds[1], polygon.bounds[0]))
