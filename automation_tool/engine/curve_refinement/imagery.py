"""Read native-resolution image windows and trace coherent normal crossings."""
import cv2
import numpy as np
from pyproj import Transformer
from scipy.spatial import cKDTree

from engine.road_detail.imagery import affine_xy, read_area


class Patch:
    def __init__(self, path, region, crs, geographic, config):
        bounds = geographic.transform_bounds(*region.bounds)
        rgb, valid, affine, raster_crs, pixel_sizes = read_area(path, bounds, crs)
        self.rgb = rgb
        self.gsd = max(pixel_sizes)
        if self.gsd > config.max_gsd_m:
            raise ValueError(f"Imagery resolution ({self.gsd:.2f} m/px) exceeds the configured limit.")
        self.to_raster = Transformer.from_crs(crs, raster_crs, always_xy=True)
        self.to_grid = Transformer.from_crs(raster_crs, crs, always_xy=True)
        self.affine = affine
        self.valid = cv2.erode(valid.astype(np.uint8), np.ones((3, 3), np.uint8),
                               borderType=cv2.BORDER_CONSTANT, borderValue=0).astype(bool)
        self.metadata = {"resolution_m_per_pixel": list(pixel_sizes), "raster_crs": str(raster_crs),
                         "pixel_corner_affine": list(affine)[:6],
                         "patch_shape_rows_columns": list(valid.shape)}
        image = np.moveaxis(rgb, 0, -1)
        low, high = np.percentile(image[valid], (2, 98))
        if high - low < 8:
            raise ValueError("Local imagery contrast is too low.")
        image = np.clip((image.astype(np.float32) - low) * 255 / (high - low), 0, 255).astype(np.uint8)
        self.gray = cv2.cvtColor(image, cv2.COLOR_RGB2GRAY)
        self.lab = cv2.cvtColor(image, cv2.COLOR_RGB2LAB)
        filtered = cv2.GaussianBlur(self.gray, (5, 5), .85)
        if config.clahe:
            filtered = cv2.createCLAHE(clipLimit=2, tileGridSize=(4, 4)).apply(filtered)
        self.gx = cv2.Sobel(filtered, cv2.CV_32F, 1, 0, ksize=3)
        self.gy = cv2.Sobel(filtered, cv2.CV_32F, 0, 1, ksize=3)
        self.gradient = cv2.magnitude(self.gx, self.gy)
        self.edges = cv2.Canny(filtered, 35, 95)
        self.edges[~self.valid] = 0

    def pixels(self, xy):
        x, y = self.to_raster.transform(*np.asarray(xy).T, errcheck=True)
        return np.column_stack(affine_xy(~self.affine, x, y)) - .5

    def grid(self, pixels):
        return np.column_stack(self.to_grid.transform(
            *affine_xy(self.affine, *(np.asarray(pixels) + .5).T), errcheck=True))


def detect(candidate, patch, config):
    arc = candidate.original
    count = max(config.min_points, int(arc.radius * arc.sweep /
                                       max(config.sample_interval_m, patch.gsd*.75)) + 1)
    fractions = np.linspace(0, 1, count)
    base = arc.points(fractions)
    normals = (base - arc.center) / arc.radius
    contour_paths, _ = cv2.findContours(patch.edges, cv2.RETR_LIST, cv2.CHAIN_APPROX_NONE)
    selections = []
    tolerance = max(.18, patch.gsd * 1.05)
    frame = patch.pixels(base + normals) - patch.pixels(base)
    frame /= np.linalg.norm(frame, axis=1)[:, None]
    for contour in contour_paths:
        if len(contour) < config.min_points:
            continue
        pixels = contour[:, 0]
        points = patch.grid(pixels)
        tree = cKDTree(points)
        hits = []
        for i, indices in enumerate(tree.query_ball_point(base, config.search_buffer_m + tolerance)):
            if not indices:
                continue
            xy = points[indices]
            delta = xy - base[i]
            signed = delta @ normals[i]
            lateral = np.linalg.norm(delta - signed[:, None] * normals[i], axis=1)
            cols, rows = pixels[indices].T
            gradient = np.column_stack([patch.gx[rows, cols], patch.gy[rows, cols]])
            magnitude = np.maximum(1, np.linalg.norm(gradient, axis=1))
            align = gradient @ frame[i] / magnitude
            flank = np.rint(pixels[indices, None] + np.array([-2, 2])[None, :, None] *
                            frame[i]).astype(int)
            flank[:, :, 0] = np.clip(flank[:, :, 0], 0, patch.gray.shape[1] - 1)
            flank[:, :, 1] = np.clip(flank[:, :, 1], 0, patch.gray.shape[0] - 1)
            colors = patch.lab[flank[:, :, 1], flank[:, :, 0]].astype(float)
            contrast = np.linalg.norm(colors[:, 0] - colors[:, 1], axis=1)
            keep = ((lateral <= tolerance) & (np.abs(signed) <= config.search_buffer_m)
                    & (np.abs(align) >= .50) & (contrast >= 8)
                    & patch.valid[flank[:, :, 1], flank[:, :, 0]].all(axis=1))
            eligible = np.flatnonzero(keep)
            if len(eligible):
                ranking = (lateral/tolerance + .35*abs(signed)/config.search_buffer_m
                           - .65*abs(align) - .3*np.minimum(contrast/45, 1))
                best = eligible[np.argmin(ranking[eligible])]
                hits.append((i, xy[best], signed[best], contrast[best], np.sign(align[best])))
        runs = []
        for hit in hits:
            if (not runs or hit[0] - runs[-1][-1][0] > 2 or hit[4] != runs[-1][-1][4]
                    or abs(hit[2] - runs[-1][-1][2]) > max(.65, 2*patch.gsd)):
                runs.append([])
            runs[-1].append(hit)
        for run in runs:
            xy = np.unique([item[1] for item in run], axis=0, return_index=True)
            unique = [run[i] for i in sorted(xy[1])]
            if len(unique) < config.min_points:
                continue
            coverage = min(len(unique) / count, (run[-1][0] - run[0][0] + 1) / count)
            contrast = float(np.median([item[3] for item in unique]))
            offsets = np.array([item[2] for item in unique])
            consistency = float(np.exp(-np.median(np.abs(np.diff(offsets))) / max(.25, patch.gsd)))
            score = .65*coverage + .16*min(contrast/40, 1) + .15*consistency - .04*abs(
                np.median(offsets))/config.search_buffer_m
            selections.append((score, np.asarray([item[1] for item in unique]), coverage,
                               contrast, consistency, float(np.median(offsets))))
    if not selections:
        return np.empty((0, 2)), 0, 0, 0, False
    selections.sort(key=lambda entry: entry[0], reverse=True)
    score, points, coverage, contrast, consistency, offset = selections[0]
    ambiguous = any(other[0] > score - .06 and abs(other[-1] - offset) > max(.6, 2*patch.gsd)
                    for other in selections[1:])
    return points, coverage, contrast, consistency, ambiguous


def experimental_snake(candidate, patch, config):
    from skimage.segmentation import active_contour

    start = candidate.original.points(np.linspace(0, 1, 32))
    pixel = patch.pixels(start)
    if not patch.valid[np.rint(pixel[:, 1]).astype(int).clip(0, len(patch.valid)-1),
                       np.rint(pixel[:, 0]).astype(int).clip(0, patch.valid.shape[1]-1)].all():
        raise ValueError("The initial contour lacks full valid image coverage.")
    snake = active_contour(patch.gradient / max(1, patch.gradient.max()), pixel[:, ::-1],
                           alpha=.012, beta=.15, w_line=1, w_edge=0, gamma=.1,
                           boundary_condition="fixed", max_px_move=.3, max_num_iter=100)
    if np.any(snake < 0) or np.any(snake >= np.array(patch.gray.shape) - 1):
        raise ValueError("Active contour left the imagery ROI.")
    if not patch.valid[tuple(np.rint(snake).astype(int).T)].all():
        raise ValueError("Active contour crossed invalid raster pixels.")
    result = patch.grid(snake[:, ::-1])
    if np.max(np.linalg.norm(result - start, axis=1)) > config.search_buffer_m:
        raise ValueError("Active contour left the permitted search corridor.")
    return result
