"""Extract continuous pavement boundaries from a georeferenced segmentation mask."""
import numpy as np
from rasterio.features import shapes
from shapely import STRtree, line_interpolate_point, transform, union_all
from shapely.geometry import LineString, Point, shape
from shapely.ops import substring

from engine.roads.geometry import line_parts


def fit_supported_arc(line, pixel_m):
    """Fit a circle with fixed endpoints and reject deviations beyond one source pixel."""
    if line.length < 3 or line.is_closed:
        return None
    stations = np.linspace(0, line.length, max(8, int(line.length / pixel_m) + 1))
    points = np.array([p.coords[0] for p in line_interpolate_point(line, stations)])
    first, last = points[0], points[-1]
    chord = last - first
    half = np.linalg.norm(chord) / 2
    if half < pixel_m:
        return None
    mid = (first + last) / 2
    offsets = points - mid
    normal = np.array([-chord[1], chord[0]]) / (2 * half)
    projections = offsets @ normal
    if np.max(np.abs(projections)) < 2 * pixel_m:
        return None
    residual = np.sum(offsets ** 2, axis=1) - half ** 2
    center = mid + normal * (np.dot(projections, residual) / (2 * np.dot(projections, projections)))
    radial = points - center
    angles = np.unwrap(np.arctan2(radial[:, 1], radial[:, 0]))
    angle = angles[-1] - angles[0]
    if not np.deg2rad(20) <= abs(angle) <= np.deg2rad(150):
        return None
    delta = np.diff(angles) * np.sign(angle)
    if np.abs(delta[delta < 0]).sum() > .10 * abs(angle):
        return None
    radius = np.linalg.norm(radial[0])
    samples = np.linspace(angles[0], angles[-1], len(points))
    arc = center + radius * np.column_stack((np.cos(samples), np.sin(samples)))
    arc[0], arc[-1] = first, last
    curve = LineString(arc)
    return curve if curve.hausdorff_distance(line) <= pixel_m else None


def smooth_junction_returns(line, nodes, pixel_m):
    if line.is_closed:
        return line, 0
    intervals = []
    for node in nodes:
        for part in line_parts(line.intersection(node.buffer(7))):
            if part.length < 3:
                continue
            start, end = sorted(line.project(Point(xy)) for xy in (part.coords[0], part.coords[-1]))
            if end - start >= 3:
                intervals.append((start, end))
    last, fitted = 0, 0
    pieces = []
    for start, end in sorted(intervals):
        if start < last:
            continue
        arc = fit_supported_arc(substring(line, start, end), pixel_m)
        if arc is None:
            continue
        if start > last:
            pieces.extend(substring(line, last, start).coords[:-1])
        pieces.extend(arc.coords[:-1])
        last = end
        fitted += 1
    if not fitted:
        return line, 0
    pieces.extend(substring(line, last, line.length).coords)
    merged = LineString(pieces)
    return (merged, fitted) if merged.is_simple else (line, 0)


def pavement_boundaries(mask, valid, affine, to_metric, review_area, guides, baseline, pixel_m,
                        junction_nodes=(), unresolved_nodes=()):
    """Return exterior curb candidates without treating holes or processing cuts as edges."""
    resolution = max(pixel_m)
    domain = review_area.buffer(-resolution)
    if not guides or not baseline or domain.is_empty or not mask.any():
        return
    guide_area = union_all([line.buffer(width / 2 + 3) for line, width in guides])
    interior = domain.intersection(guide_area.buffer(-resolution))
    if unresolved_nodes:
        interior = interior.difference(union_all([node.buffer(4) for node in unresolved_nodes]))
    index = STRtree([row["geometry"] for row in baseline])
    pixels = (mask & valid).astype(np.uint8)
    for geom, _ in shapes(pixels, mask=pixels.astype(bool), transform=affine):
        polygon = transform(shape(geom), to_metric.transform, interleaved=False)
        if not polygon.is_valid or polygon.area < 8:
            continue
        outline = LineString(polygon.exterior.coords)
        for section in line_parts(outline.intersection(interior)):
            candidate = section.simplify(0.8 * resolution, preserve_topology=True)
            if (not candidate.is_simple or candidate.length < 3
                    or not interior.buffer(resolution * 0.8).covers(candidate)):
                continue
            fitted, arcs = smooth_junction_returns(candidate, junction_nodes, resolution)
            if interior.buffer(resolution * 0.8).covers(fitted):
                candidate = fitted
            else:
                arcs = 0
            distances = np.linspace(0, candidate.length, max(3, int(candidate.length / 1.5) + 1))
            sample = line_interpolate_point(candidate, distances)
            pairs, shifts = index.query_nearest(sample, max_distance=8, all_matches=False,
                                               return_distance=True)
            if len(shifts) < 0.6 * len(sample):
                continue
            ids, counts = np.unique(pairs[1], return_counts=True)
            tags = baseline[int(ids[np.argmax(counts)])]
            road_ids = sorted({baseline[int(i)]["road_id"] for i, count in zip(ids, counts) if count >= 2})
            yield candidate, {
                "road_id": tags["road_id"],
                "road_ids": road_ids or [tags["road_id"]],
                "side": tags["side"] if len(road_ids) <= 1 else "connected_boundary",
                "median_shift_m": round(float(np.median(shifts)), 3),
                "status": "requires_review",
                "vertices": len(candidate.coords),
                "fitted_returns": arcs,
            }
