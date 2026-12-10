"""Read and constrain existing circular corners in the saved engineering CRS."""
from dataclasses import dataclass
from hashlib import sha256
import json
from math import cos, degrees, pi, sin
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely import STRtree, transform, union_all
from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import nearest_points

from engine.roads.curve_review import calculate_xy_curve
from engine.roads.geometry import line_parts, require_metric


def read_features(folder, name):
    path = folder / f"{name}.geojson"
    return json.loads(path.read_bytes())["features"] if path.is_file() else []


@dataclass(frozen=True)
class Arc:
    center: tuple
    radius: float
    start: float
    sweep: float

    def points(self, fractions):
        angle = self.start + self.sweep * np.asarray(fractions)
        return np.asarray(self.center) + self.radius * np.stack(
            (np.cos(angle), np.sin(angle)), axis=-1)

    @property
    def line(self):
        count = max(32, int(self.radius * self.sweep / .1))
        return LineString(self.points(np.linspace(0, 1, count + 1)))

    def distances(self, points):
        vectors = points - self.center
        angles = (np.arctan2(vectors[:, 1], vectors[:, 0]) - self.start) % (2 * pi)
        radial = np.abs(np.linalg.norm(vectors, axis=1) - self.radius)
        endpoint = np.linalg.norm(points[:, None] - self.points([0, 1]), axis=2).min(axis=1)
        return np.where(angles <= self.sweep, radial, endpoint)

    def describe(self):
        return {
            "center_xy": list(self.center), "radius_m": self.radius,
            "start_angle_deg": degrees(self.start) % 360,
            "end_angle_deg": degrees(self.start + self.sweep) % 360,
            "sweep_deg": degrees(self.sweep), "orientation": "counterclockwise",
            "start_xy": self.points(0).tolist(), "end_xy": self.points(1).tolist(),
        }


@dataclass(frozen=True)
class Candidate:
    id: str
    junction_id: str
    junction_type: str
    node: Point
    original: Arc
    original_line: LineString
    vertex: np.ndarray
    directions: np.ndarray
    supports: tuple
    available: float

    def arc(self, radius):
        # The fillet family is a homothety about the intersection of its supports.
        center = self.vertex + (np.asarray(self.original.center) - self.vertex) * (
            radius / self.original.radius)
        return Arc(tuple(center), radius, self.original.start, self.original.sweep)


def read_parts(folder, name, to_grid):
    for feature in read_features(folder, name):
        geom = feature.get("geometry")
        if geom:
            for part in line_parts(transform(shape(geom), to_grid, interleaved=False)):
                if part.length > .05:
                    yield part, feature["properties"]


def junction_nodes(roads):
    """Count distinct approaches, including ways that intersect between vertices."""
    lines = [line for line, _ in roads]
    tree = STRtree(lines)
    locations = {}
    for i, (line, props) in enumerate(roads):
        level = props.get("level", "0")
        for j in tree.query(line, predicate="dwithin", distance=.08):
            if j <= i or roads[j][1].get("level", "0") != level:
                continue
            overlap = line.intersection(lines[j])
            if overlap.is_empty:
                a, b = nearest_points(line, lines[j])
                # Reprojected endpoint-on-line junctions can differ by millimetres.
                if not any(point.distance(Point(end)) <= .08 for point, road in (
                        (a, line), (b, lines[j])) for end in (road.coords[0], road.coords[-1])):
                    continue
                overlap = LineString([a, b]).interpolate(.5, normalized=True)
            for node in getattr(overlap, "geoms", (overlap,)):
                if node.geom_type == "Point" and not node.is_empty:
                    locations[level, round(node.x, 2), round(node.y, 2)] = node
    for (level, x, y), node in sorted(locations.items()):
        directions = []
        for i in tree.query(node.buffer(.08), predicate="intersects"):
            line, props = roads[i]
            if props.get("level", "0") != level:
                continue
            station = line.project(node)
            for delta in (-4, 4):
                end = np.clip(station + delta, 0, line.length)
                if abs(end - station) < 1:
                    continue
                direction = np.asarray(line.interpolate(end).coords[0]) - node.coords[0]
                direction /= np.linalg.norm(direction)
                if not any(direction @ other > .94 for other in directions):
                    directions.append(direction)
        opposite = any(a @ b < -.90 for i, a in enumerate(directions) for b in directions[i+1:])
        kind = {3: "T_JUNCTION", 4: "FOUR_WAY"}.get(len(directions))
        if kind and (len(directions) == 4 or opposite):
            yield node, f"JUNCTION_{sha256(f'{level}:{x}:{y}'.encode()).hexdigest()[:12]}", kind, directions


def find_support(edges, tree, point, direction, vertex):
    """Verify a collinear saved edge and measure its available straight reach."""
    probe = LineString([vertex, point + direction * 3])
    matches = []
    for index in tree.query(probe.buffer(.15), predicate="intersects"):
        coords = np.asarray(edges[index].coords)[:, :2]
        for a, b in zip(coords, coords[1:]):
            offsets = np.array([a - vertex, b - vertex])
            if np.max(np.abs(offsets @ [-direction[1], direction[0]])) > .01:
                continue
            low, high = sorted(offsets @ direction)
            tangent = (point - vertex) @ direction
            if high > tangent + .20 and low <= tangent + .15:
                matches.append((float(high), LineString([a, b])))
    return max(matches, key=lambda item: item[0], default=None)


def load_candidates(folder):
    folder = Path(folder)
    crs = json.loads((folder / "report.json").read_bytes())["metric_crs"]
    require_metric(crs)
    to_grid = Transformer.from_crs(4326, crs, always_xy=True).transform
    to_geo = Transformer.from_crs(crs, 4326, always_xy=True)
    bounds = union_all([transform(shape(f["geometry"]), to_grid, interleaved=False)
                        for f in read_features(folder, "boundary")])
    edges = [line for line, _ in read_parts(folder, "plat_boc_edges", to_grid)]
    centerlines = list(read_parts(folder, "road_centerlines", to_grid))
    edge_tree = STRtree(edges)
    sources = read_features(folder, "plat_corner_arcs")
    nodes = list(junction_nodes(centerlines)) if sources else []
    node_tree = STRtree([node[0] for node in nodes])
    candidates, skipped = {}, []
    for f in sources:
        props = f["properties"]
        ident = f"BOC_{props['arc_id']}"
        geometry = transform(shape(f["geometry"]), to_grid, interleaved=False)
        reason = "Generated road-end cap or unsupported curve type."
        if props.get("kind") == "Corner":
            reason = "No unambiguous T- or four-way junction and matching straight BOC supports."
            controls = props.get("points")
            if controls and len(controls) == 3:
                center, radius, start, sweep = calculate_xy_curve([to_grid(*p) for p in controls], None)
                arc = Arc(tuple(center), radius, start, sweep)
                endpoints = arc.points([0, 1])
                directions = np.array([[sin(start), -cos(start)],
                                       [-sin(start+sweep), cos(start+sweep)]])
                if .05 < sweep < pi - .05:
                    setback = radius * np.tan(sweep / 2)
                    vertex = endpoints[0] - directions[0] * setback
                    supports = [find_support(edges, edge_tree, p, d, vertex)
                                for p, d in zip(endpoints, directions)]
                    matches = [nodes[i] for i in node_tree.query(Point(vertex).buffer(25))
                               if all(any(direction @ arm > .92 for arm in nodes[i][3])
                                      for direction in directions)]
                    matches.sort(key=lambda item: item[0].distance(Point(vertex)))
                    if all(supports) and matches and (len(matches) == 1 or (
                            matches[1][0].distance(Point(vertex)) -
                            matches[0][0].distance(Point(vertex)) > 2)):
                        node, junction_id, kind, _ = matches[0]
                        if node.distance(Point(vertex)) <= 25:
                            reaches, lines = zip(*supports)
                            candidates[ident] = Candidate(ident, junction_id, kind, node, arc, geometry,
                                                          vertex, directions, lines, min(reaches))
                            continue
        skipped.append({"curve_id": ident, "reason": reason, "original_geometry": f["geometry"]})
    approved_support = folder / "imagery_reference_support.geojson"
    if approved_support.is_file():
        lines = [transform(shape(item["geometry"]), to_grid, interleaved=False)
                 for item in read_features(folder, "imagery_reference_support")]
        reviewed = STRtree(lines)

        def trace_supported(point, direction):
            zone = LineString([point + .15*direction, point + 3*direction]).buffer(.15)
            indices = reviewed.query(zone, predicate="intersects")
            return any(lines[index].intersection(zone).length >= .60 for index in indices)

        for ident, candidate in list(candidates.items()):
            if not all(trace_supported(point, direction)
                       for point, direction in zip(candidate.original.points([0, 1]), candidate.directions)):
                skipped.append({"curve_id": ident, "reason": "Both tangent approaches require reviewed BOC evidence.",
                                "original_geometry": mapping(transform(
                                    candidate.original_line, to_geo.transform, interleaved=False))})
                del candidates[ident]
    obstacles = edges + [line for line, _ in centerlines] + [
        transform(shape(f["geometry"]), to_grid, interleaved=False) for f in sources]
    return crs, to_geo, bounds, obstacles, STRtree(obstacles), candidates, skipped
