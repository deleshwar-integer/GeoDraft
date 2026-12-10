"""Apply engineer-accepted reference sections to the existing modeled BOC corridor."""
from collections import defaultdict

from pyproj import Transformer
from shapely import transform
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import substring


def splice(line, replacements):
    ordered = []
    for replacement in replacements:
        a, b = [line.project(Point(replacement.coords[index])) for index in (0, -1)]
        if a > b:
            a, b = b, a
            replacement = LineString(list(replacement.coords)[::-1])
        start, finish = line.interpolate(a), line.interpolate(b)
        if b-a < 1 or max(start.distance(Point(replacement.coords[0])),
                          finish.distance(Point(replacement.coords[-1]))) > .10:
            raise ValueError("An accepted section no longer matches the original BOC endpoints.")
        new = [start.coords[0], *list(replacement.coords)[1:-1], finish.coords[0]]
        ordered.append((a, b, new))
    if not ordered:
        return line
    previous = 0
    output = []

    def copy_span(a, b):
        segment = substring(line, a, b)
        output.extend(list(segment.coords))

    for a, b, new in sorted(ordered, key=lambda item: item[0]):
        if a < previous - .001:
            raise ValueError("Reviewed BOC sections overlap. Accept a single correction for each stretch.")
        copy_span(previous, a)
        output.extend(new)
        previous = b
    copy_span(previous, line.length)
    # The original tail and the corrected section share their splice endpoints.
    result = LineString([point for index, point in enumerate(output)
                         if index == 0 or point != output[index-1]])
    if not result.is_simple:
        raise ValueError("Accepted BOC sections create a crossing.")
    return result


def placed_section(geometry, source_axis, old_section, new_section, width=None):
    base = Point(geometry.coords[0]) if geometry.geom_type == "Point" else geometry.centroid
    if source_axis.distance(base) > .15:
        return None
    station = old_section.project(base)
    if base.distance(old_section.interpolate(station)) > .15:
        return None
    fraction = station/old_section.length
    position = new_section.interpolate(fraction, normalized=True)
    if width is None:
        return position
    distance = fraction*new_section.length
    a = new_section.interpolate(max(0, distance-.7))
    b = new_section.interpolate(min(new_section.length, distance+.7))
    dx, dy = b.x-a.x, b.y-a.y
    hyp = (dx*dx+dy*dy)**.5
    if hyp < 1e-8:
        raise ValueError("A corrected BOC dimension has no usable road direction.")
    x, y = -dy/hyp*width/2, dx/hyp*width/2
    return LineString([(position.x+x, position.y+y), (position.x-x, position.y-y)])


def rebuild_reference(edges, centers, dimensions, points, crs, proposals):
    """Rebuild accepted BOC intervals before the existing junction and CAD stages."""
    if not isinstance(proposals, list) or not proposals or len(proposals) > 300:
        raise ValueError("Supply one or more accepted BOC reference sections.")
    grid = Transformer.from_crs(4326, crs, always_xy=True).transform
    geo = Transformer.from_crs(crs, 4326, always_xy=True).transform

    def to_grid(geometry):
        return transform(geometry, grid, interleaved=False)

    def to_geo(geometry):
        return transform(geometry, geo, interleaved=False)

    center_lines = [to_grid(row["geometry"]) for row in centers]
    edge_lines = [to_grid(shape(item["geometry"])) if item["properties"]["feature"] == "BOC"
                  else None for item in edges]
    center_parts, edge_parts = defaultdict(list), defaultdict(list)
    measurements = defaultdict(list)
    accepted = set()

    for proposal in proposals:
        road, key = proposal["road_id"], proposal["segment_id"]
        if proposal.get("validation_status") != "geometry_checked" or key in accepted:
            raise ValueError("The accepted section has an invalid review contract.")
        accepted.add(key)
        new_mid = to_grid(shape(proposal["corrected_midpoint"]))
        old_mid = LineString([grid(*station["original_boc_midpoint"]) for station in proposal["stations"]])
        nearby = [(max(axis.distance(Point(point)) for point in (old_mid.coords[0], old_mid.coords[-1])), index)
                  for index, (row, axis) in enumerate(zip(centers, center_lines)) if row["road"] == road]
        if not nearby:
            raise ValueError(f"No matching saved BOC axis for {road}.")
        distance, center = min(nearby)
        if distance > .10:
            raise ValueError(f"The accepted alignment no longer matches the saved road {road}.")
        corridor = centers[center]["corridor_id"]
        available = [index for index, item in enumerate(edges)
                     if item["properties"].get("corridor_id") == corridor and edge_lines[index] is not None]
        if len(available) != 2:
            raise ValueError(f"The saved BOC pair for {road} has changed.")
        center_parts[center].append(new_mid)
        # GeoJSON boundary arrays are right and left by the sampled axis direction. Match by endpoints.
        boundaries = [to_grid(shape(geometry)) for geometry in proposal["corrected_boc"]]

        def match(indices):
            return sum(sum(edge_lines[i].distance(Point(path.coords[j])) for j in (0, -1))
                       for i, path in zip(indices, boundaries))

        indices = min((available, available[::-1]), key=match)
        for index, replacement in zip(indices, boundaries):
            edge_parts[index].append(replacement)
        measurements[road].append((center_lines[center], old_mid, new_mid))

    for index, replacements in center_parts.items():
        centers[index]["geometry"] = to_geo(splice(center_lines[index], replacements))
        centers[index]["reference"] = "Reviewed station-wise imagery alignment"
    for index, replacements in edge_parts.items():
        edges[index]["geometry"] = mapping(to_geo(splice(edge_lines[index], replacements)))
        edges[index]["properties"]["status"] = "reviewed_imagery_reference_boc"
    for items in (points, dimensions):
        for row in items:
            props = row["properties"] if items is points else row
            if items is dimensions and props.get("edge_type") != "BOC":
                continue
            candidates = measurements[props["road"]]
            if not candidates:
                continue
            original = to_grid(shape(row["geometry"]) if items is points else row["geometry"])
            for axis, old, new in candidates:
                replacement = placed_section(original, axis, old, new,
                                             None if items is points else row["width_m"])
                if replacement is not None:
                    row["geometry"] = mapping(to_geo(replacement)) if items is points else to_geo(replacement)
                    if items is points:
                        props["status"] = "reviewed_imagery_reference_boc"
                    break
    return {road: {"mode": "station_wise_reviewed", "sections": len(parts), "preserves_widths": True}
            for road, parts in measurements.items() if parts}
