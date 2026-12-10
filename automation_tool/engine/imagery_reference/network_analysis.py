"""Road/DA registration checks and review-only junction connection hypotheses."""
from collections import defaultdict

import numpy as np
from shapely import STRtree, transform
from shapely.geometry import LineString, Point, mapping, shape

from engine.boc.alignment import axes_by_road


def common_offset(observations):
    """Fit a common XY offset to independently supported cross-road normals."""
    sources = defaultdict(list)
    for road, source, normal, shift, control in observations:
        sources[source].append((road, normal, shift, control))
    results = []
    for source, samples in sorted(sources.items()):
        by_road = defaultdict(list)
        for road, normal, shift, control in samples:
            by_road[road].append((normal, shift))
        roads = {key: values for key, values in by_road.items() if len(values) >= 6}
        if len(roads) < 3:
            continue

        def fit(road_keys):
            design, shifts = [], []
            for road in road_keys:
                values = roads[road]
                weight = 1 / np.sqrt(len(values))
                for normal, shift in values:
                    design.append(np.asarray(normal) * weight)
                    shifts.append(shift * weight)
            direction = np.asarray(design)
            singular = np.linalg.svd(direction, compute_uv=False)
            if singular[-1] < .25 * singular[0]:
                return None
            return np.linalg.lstsq(direction, shifts, rcond=None)[0]

        vector = fit(roads)
        if vector is None or np.linalg.norm(vector) < .25:
            continue
        errors = {}
        for road, values in roads.items():
            held_out = fit(k for k in roads if k != road)
            if held_out is not None:
                errors[road] = float(np.median([abs(np.dot(normal, held_out)-shift)
                                                for normal, shift in values]))
        controls = [float(control) for _, _, _, control in samples if control is not None]
        status = ("possible_common_offset" if len(errors) >= 3 and max(errors.values()) <= .30
                  else "inconsistent_or_insufficient_cross_validation")
        results.append({"source": source[0], "acquisition_date": source[1], "status": status,
                        "candidate_xy_m": vector.tolist(), "roads": sorted(roads),
                        "held_out_road_median_errors_m": errors,
                        "independent_image_control_rmse_max_m": max(controls, default=None),
                        "action": "review_registration_and_stage_one_geometry"})
    return results


def disconnected_junctions(data, crs, geographic, boundary, max_gap=2.0):
    """Find isolated approach ends near another road and propose a connection for review."""
    features = data["centerlines"]["features"]
    grades = defaultdict(set)
    for item in features:
        props = item["properties"]
        for key in ("level", "layer"):
            value = props.get(key)
            if isinstance(value, (int, float, str)) and str(value).strip():
                try:
                    grades[props["road"]].add(float(value))
                except ValueError:
                    pass
                break
    roads = axes_by_road([{"road": item["properties"]["road"], "geometry": shape(item["geometry"])}
                        for item in features], crs)
    names, lines = [], []
    for name, parts in roads.items():
        for line in parts:
            names.append(name)
            lines.append(line)
    index = STRtree(lines)
    results = []
    seen = set()
    for i, line in enumerate(lines):
        if line.length < 4:
            continue
        for endpoint, inner in ((0, 1.5), (-1, line.length-1.5)):
            tip = Point(line.coords[endpoint])
            if boundary.boundary.distance(tip) < max_gap:
                continue
            nearby = [j for j in index.query(tip.buffer(max_gap)) if j != i and lines[j].distance(tip) <= max_gap]
            if any(lines[j].distance(tip) <= .10 for j in nearby):
                continue
            direction = np.asarray(tip.coords[0][:2]) - np.asarray(line.interpolate(inner).coords[0][:2])
            length = np.linalg.norm(direction)
            if length < 1e-6:
                continue
            matches = []
            for j in nearby:
                if names[j] == names[i]:
                    continue
                target = lines[j].interpolate(lines[j].project(tip))
                delta = np.asarray(target.coords[0][:2]) - np.asarray(tip.coords[0][:2])
                distance = np.linalg.norm(delta)
                if np.dot(direction[:2], delta)/(length*distance) < .85:
                    continue
                connector = LineString([tip, target])
                if not boundary.covers(connector):
                    continue
                if any(k not in (i, j) for k in index.query(connector, predicate="intersects")):
                    continue
                matches.append((float(distance), int(j), connector))
            matches.sort(key=lambda item: item[0])
            if not matches or len(matches) > 1 and matches[1][0] - matches[0][0] <= .40:
                continue
            distance, j, connector = matches[0]
            from_grade, target_grade = grades[names[i]], grades[names[j]]
            grade = ("grade_conflict" if from_grade and target_grade and from_grade.isdisjoint(target_grade)
                     else "same_mapped_grade" if len(from_grade) == 1 and from_grade == target_grade
                     else "grade_unverified")
            key = tuple(sorted(tuple(round(v, 2) for v in xy) for xy in connector.coords))
            if key in seen:
                continue
            seen.add(key)
            results.append({"road_id": names[i], "target_road_id": names[j], "gap_m": distance,
                            "geometry": mapping(transform(connector, geographic.transform, interleaved=False)),
                            "qc_state": "network_conflict" if grade == "grade_conflict" else "review_required",
                            "grade_check": grade,
                            "reason": ("Mapped grade levels differ." if grade == "grade_conflict"
                                       else "Confirm physical connectivity and grade before designing the junction.")})
    return results


def validate_trial_network(data, crs, profiles):
    """Reject added contacts with separately modeled road boundaries and conflicting trials."""
    from pyproj import Transformer
    from shapely.ops import unary_union

    project = Transformer.from_crs(4326, crs, always_xy=True).transform

    def projected(geometry):
        return transform(shape(geometry), project, interleaved=False)

    axes = data["centerlines"]["features"]
    edges = data["edges"]["features"]
    obstacles = [(row["properties"]["road"], projected(row["geometry"])) for row in [*axes, *edges]]
    tree = STRtree([item[1] for item in obstacles])
    paths = []
    results = {}
    for profile in profiles:
        identifier = profile["segment_id"]
        original = unary_union([projected(item) for item in profile["original_boc"]])
        proposed = unary_union([projected(item) for item in profile["corrected_boc"]])
        failures = []
        for index in tree.query(proposed, predicate="intersects"):
            road, obstacle = obstacles[index]
            if road == profile["road_id"]:
                continue
            contact = proposed.intersection(obstacle)
            prior = original.intersection(obstacle)
            if prior.is_empty or not prior.buffer(.15).covers(contact):
                failures.append({"reason": "new_contact_with_adjacent_road", "road": road})
        results[identifier] = failures
        paths.append((identifier, profile["road_id"], original, proposed))
    planned_tree = STRtree([item[3] for item in paths])
    for i, (identifier, road, original, proposed) in enumerate(paths):
        for j in planned_tree.query(proposed, predicate="intersects"):
            if j <= i or road == paths[j][1]:
                continue
            other_id, other_road, other_original, other_proposed = paths[j]
            prior = original.intersection(other_original)
            contact = proposed.intersection(other_proposed)
            if prior.is_empty or not prior.buffer(.15).covers(contact):
                results[identifier].append({"reason": "conflicting_trial_geometry", "road": other_road})
                results[other_id].append({"reason": "conflicting_trial_geometry", "road": road})
    return results


def native_seams(tracked):
    """Check overlap coordinate grids before combining evidence from adjacent windows."""
    previous = None
    findings = []
    for strip, _ in tracked:
        if previous is not None and previous.window.part == strip.window.part:
            a, b = previous.metadata, strip.metadata
            if abs(strip.window.start - previous.window.end) <= .01 and "affine" in a and "affine" in b:
                source_keys = ("source", "acquisition_date", "capture", "raster_crs")
                same_source = all(a.get(key) == b.get(key) for key in source_keys)
                affine_a, affine_b = np.asarray(a["affine"]), np.asarray(b["affine"])
                linear = affine_a[[0, 1, 3, 4]].reshape(2, 2)
                same_step = np.allclose(linear.ravel(), affine_b[[0, 1, 3, 4]], atol=1e-8, rtol=0)
                fractional_error = None
                if same_step and abs(np.linalg.det(linear)) > 1e-12:
                    pixels = np.linalg.solve(linear, (affine_b-affine_a)[[2, 5]])
                    fractional_error = float(np.max(np.abs(pixels-np.round(pixels))))
                findings.append({"windows": [previous.window.id, strip.window.id],
                                 "compatible": bool(same_source and fractional_error is not None
                                                    and fractional_error <= .05),
                                 "same_source": same_source, "fractional_origin_error_px": fractional_error})
        previous = strip
    return findings
