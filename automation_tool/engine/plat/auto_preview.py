"""Preview plat widths around the mapped road alignment."""
from collections import defaultdict
from difflib import SequenceMatcher
import logging
from math import isfinite
from pathlib import Path

import geopandas as gpd
import numpy as np
from pandas import notna
from pyproj import Transformer
from shapely import transform
from shapely.geometry import LineString, Point, box, mapping
from shapely.ops import linemerge, unary_union

from engine.sources.osm_fetcher import download_map_xml, fetch_roads
from engine.plat.curve_map import map_curve_previews
from engine.plat.field import road_key
from engine.plat.geometry import UNIT_METRES

# Matching and extent limits are in projected metres.
MATCH_DISTANCE = 30
END_MARGIN = 25
MAX_WIDTH_GAP = 250
DIRECTIONAL = {"north", "south", "east", "west"}
WIDTH_FIELDS = {"ROW": "row_width", "BOC": "boc_width", "EOC": "eoc_width"}
LOG = logging.getLogger(__name__)


def names_match(observed, mapped):
    a = road_key(observed).split()
    b = road_key(mapped).split()
    if a == b:
        return 0
    if a and b and a[0] in DIRECTIONAL and b[0] in DIRECTIONAL and a[0] != b[0]:
        return None
    a = a[1:] if a and a[0] in DIRECTIONAL else a
    b = b[1:] if b and b[0] in DIRECTIONAL else b
    if a == b:
        return 1
    if len(a) < 2 or len(b) < 2 or a[-1] != b[-1]:
        return None
    score = SequenceMatcher(None, " ".join(a[:-1]), " ".join(b[:-1])).ratio()
    return 2 if score >= 0.90 else None


def merged_lines(roads, metric):
    by_name = defaultdict(list)
    if roads.crs is None or "name" not in roads:
        return []
    for _, row in roads.to_crs(metric).iterrows():
        geometry = row.geometry
        if not isinstance(row["name"], str) or geometry is None or geometry.is_empty:
            continue
        value = row.get("layer")
        level = str(value).removesuffix(".0") if notna(value) else (
            "1" if str(row.get("bridge")) == "yes" else "-1" if str(row.get("tunnel")) == "yes" else "0")
        key = road_key(row["name"]), level
        if geometry.geom_type == "LineString":
            by_name[key].append(geometry)
        elif geometry.geom_type == "MultiLineString":
            by_name[key].extend(geometry.geoms)
    lines = []
    for (name, level), members in sorted(by_name.items()):
        combined = unary_union(members)
        if combined.geom_type == "MultiLineString":
            combined = linemerge(combined)
        parts = [combined] if combined.geom_type == "LineString" else combined.geoms
        lines.extend((name, part, level) for part in parts if part.geom_type == "LineString" and part.length > 0)
    return lines


def match_points(observations, lines, transform_xy):
    assignments, reasons = {}, {}
    for observation in observations:
        fid = observation["fid"]
        if not observation.get("road") or "lon_lat" not in observation:
            reasons[fid] = "road name or position missing"
            continue
        point = Point(transform_xy(*observation["lon_lat"]))
        options = []
        for index, (name, line, _) in enumerate(lines):
            rank = names_match(observation["road"], name)
            if rank is None:
                continue
            distance = line.distance(point)
            if distance <= MATCH_DISTANCE:
                options.append((rank, distance, index))
        if not options:
            reasons[fid] = "no nearby named centerline"
            continue
        options.sort()
        rank, distance, index = options[0]
        if any(other_rank == rank and other_distance - distance < 1 and lines[other][0] != lines[index][0]
               for other_rank, other_distance, other in options[1:]):
            reasons[fid] = "ambiguous nearby road names"
            continue
        line = lines[index][1]
        assignments[fid] = (index, line.project(point), distance)
    return assignments, reasons


def saved_centerlines(folder, area):
    for path in sorted(Path(folder).glob("*/road_centerlines.geojson"),
                       key=lambda item: item.stat().st_mtime, reverse=True)[:24]:
        try:
            frame = gpd.read_file(path, bbox=area.bounds)
        except (ValueError, OSError, RuntimeError):
            LOG.warning("Could not read saved centerlines from %s", path)
            continue
        if not frame.empty:
            yield frame


def osm_centerlines(area, work):
    if area.bounds[2] - area.bounds[0] > 0.15 or area.bounds[3] - area.bounds[1] > 0.15:
        return None
    boundary = gpd.GeoDataFrame(geometry=[area], crs=4326)
    try:
        path = work / "preview-osm.osm"
        download_map_xml(boundary, path)
        return fetch_roads(boundary, xml_path=path)
    except RuntimeError as error:
        LOG.info("Automatic ROW preview reference unavailable: %s", error)
        return None


def cross_section(line, station, half_width):
    before = line.interpolate(max(0, station - 0.75))
    after = line.interpolate(min(line.length, station + 0.75))
    anchor = line.interpolate(station)
    dx, dy = after.x - before.x, after.y - before.y
    length = np.hypot(dx, dy)
    if length < 1e-9:
        return None
    ox, oy = -dy / length * half_width, dx / length * half_width
    return (anchor.x + ox, anchor.y + oy), (anchor.x - ox, anchor.y - oy)


def corridor(line, records, unit, to_geo, *, full_length=False):
    """Interpolate widths between nearby stations and preserve reference bends."""
    station_widths = defaultdict(list)
    for _, station, width, _ in records:
        station_widths[station].append(width * UNIT_METRES[unit])
    stations = sorted(station_widths)
    if any(max(values) - min(values) > 0.3 for values in station_widths.values()):
        return ()
    widths = [float(np.median(station_widths[station])) for station in stations]
    start = 0 if full_length else max(0, stations[0] - END_MARGIN)
    end = line.length if full_length else min(line.length, stations[-1] + END_MARGIN)
    if end - start < 1:
        return ()
    coordinates = list(line.coords)
    vertices = [line.project(Point(p)) for p in coordinates]
    checkpoints = sorted({start, end, *stations, *(d for d in vertices if start < d < end)})
    points = []
    for station in checkpoints:
        half = float(np.interp(station, stations, widths)) / 2
        pair = cross_section(line, station, half)
        if pair is None:
            return ()
        points.append(pair)
    left = LineString([pair[0] for pair in points])
    right = LineString([pair[1] for pair in points])
    if not left.is_simple or not right.is_simple or left.intersects(right):
        return ()
    return tuple((mapping(transform(edge, to_geo, interleaved=False)), edge.length / UNIT_METRES[unit])
                 for edge in (left, right))


def preview_layer(feature, column, records, lines, selected, reasons, unit, to_geo, source,
                  *, full_length=False, dimensions=None, midpoints=None, boc_lines=None):
    unmatched = reasons.copy()
    grouped = defaultdict(list)
    available = 0
    for item in records:
        fid = item["fid"]
        width = item.get(column)
        if width is None or not isfinite(width) or width <= 0:
            unmatched[fid] = f"{feature} width missing or invalid"
            continue
        available += 1
        if fid in selected:
            index, station, distance = selected[fid]
            grouped[index].append((fid, station, width, distance))
    features, covered, roads = [], set(), set()
    for index, stations in grouped.items():
        name, line, level = lines[index]
        groups = []
        for record in sorted(stations, key=lambda item: item[1]):
            if not groups or (not full_length and record[1] - groups[-1][-1][1] > MAX_WIDTH_GAP):
                groups.append([])
            groups[-1].append(record)
        for number, group in enumerate(groups, start=1):
            geometry = corridor(line, group, unit, to_geo, full_length=full_length)
            fids = [record[0] for record in group]
            if not geometry:
                unmatched.update({fid: "could not build a usable offset at this road section" for fid in fids})
                continue
            covered.update(fids)
            roads.add(name)
            if boc_lines is not None:
                boc_lines.append({"road": name.title(), "reference": source, "corridor_id": f"{index}:{number}",
                                  "geometry": transform(line, to_geo, interleaved=False)})
            if dimensions is not None or midpoints is not None:
                for fid, station, width, _ in group:
                    width_m = width * UNIT_METRES[unit]
                    pair = cross_section(line, station, width_m / 2)
                    if pair is None:
                        continue
                    if dimensions is not None:
                        axis = transform(LineString(pair), to_geo, interleaved=False)
                        dimensions.append({"geometry": axis, "road": name.title(), "edge_type": feature,
                                           "fid": fid, "width": width, "input_unit": unit,
                                           "width_m": width_m})
                    if midpoints is not None:
                        # BOC and ROW use the same mapped center at this station.
                        center = transform(line.interpolate(station), to_geo, interleaved=False)
                        midpoints.append({"type": "Feature", "geometry": mapping(center), "properties": {
                            "feature": "boc_midpoint", "road": name.title(), "field_fid": fid,
                            "boc_width": width, "unit": unit, "map_reference": source,
                            "status": "auto_preview",
                        }})
            for side, (shape, length) in zip(("left", "right"), geometry):
                features.append({"type": "Feature", "geometry": shape, "properties": {
                    "road": name.title(), "id": f"{name} {feature} {side} {number}", "feature": feature,
                    "side": side, "length": length, "unit": unit, "field_fids": fids,
                    "corridor_id": f"{index}:{number}", "level": level,
                    "status": "auto_preview", "map_reference": source,
                    "width_model": (f"{feature} field widths interpolated between stations and extended "
                                    "to the mapped road ends" if full_length else
                                    f"{feature} widths centered on mapped road alignment"),
                }})
    return features, {"available": available, "covered": len(covered), "roads": len(roads),
                      "uncovered": [{"fid": item["fid"], "road": item.get("road"), "reason": unmatched[item["fid"]]}
                                    for item in records if item["fid"] not in covered]}


def generate_preview(field, saved_runs, work, *, reference_roads=None, reference_source=None,
                     full_length=False, dimensions=None, curves=(), boc_lines=None):
    records = field["observations"]
    positions = [item["lon_lat"] for item in records if "lon_lat" in item]
    unit = field["unit"]
    if not positions:
        reasons = {item["fid"]: "position missing" for item in records}
        layers = {feature: preview_layer(feature, column, records, [], {}, reasons, unit, None, None)[1]
                  for feature, column in WIDTH_FIELDS.items()}
        return [], {"points": len(records), **layers["ROW"], "source": None, "layers": layers}
    longitude, latitude = zip(*positions)
    area = box(min(longitude) - .0015, min(latitude) - .0015, max(longitude) + .0015, max(latitude) + .0015)
    metric = gpd.GeoSeries([area], crs=4326).estimate_utm_crs()
    to_xy = Transformer.from_crs(4326, metric, always_xy=True).transform
    to_geo = Transformer.from_crs(metric, 4326, always_xy=True).transform
    lines, selected, source = [], {}, None
    _, reasons = match_points(records, [], to_xy)
    if reference_roads is not None:
        lines = merged_lines(reference_roads, metric)
        selected, reasons = match_points(records, lines, to_xy)
        source = reference_source
    else:
        for frame in saved_centerlines(saved_runs, area):
            candidates = merged_lines(frame, metric)
            matches, failures = match_points(records, candidates, to_xy)
            if len(matches) > len(selected):
                lines, selected, reasons, source = candidates, matches, failures, "saved mapped centerlines"
            if len(selected) == len(records):
                break
        if len(selected) < len(records):
            frame = osm_centerlines(area, work)
            if frame is not None:
                candidates = merged_lines(frame, metric)
                matches, failures = match_points(records, candidates, to_xy)
                if len(matches) > len(selected):
                    lines, selected, reasons, source = candidates, matches, failures, "OpenStreetMap centerlines"

    features, layers, midpoints = [], {}, []
    for feature, column in WIDTH_FIELDS.items():
        geometry, coverage = preview_layer(feature, column, records, lines, selected, reasons, unit, to_geo, source,
                                           full_length=full_length, dimensions=dimensions,
                                           midpoints=midpoints if feature == "BOC" else None,
                                           boc_lines=boc_lines if feature == "BOC" else None)
        features.extend(geometry)
        layers[feature] = coverage
    coverage = {"points": len(records), **layers["ROW"], "source": source, "layers": layers}
    if curves:
        curve_lines = [(name, line) for name, line, _ in lines]
        curve_features, coverage["curve_checks"] = map_curve_previews(curves, curve_lines, features, to_xy, to_geo, source)
        features.extend(curve_features)
    return [*features, *midpoints], coverage
