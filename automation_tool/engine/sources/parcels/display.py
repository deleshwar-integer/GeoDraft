"""Clip original parcel edges to the DA without inventing property edges at the cut."""
from functools import lru_cache
from hashlib import sha256
import json
import os
from pathlib import Path

import geopandas as gpd
from shapely.geometry import MultiLineString, Point
from engine.sources.parcels.address import property_address


def display_with_row(frame, boundary, folder=None):
    drawing = parcel_lines(frame, boundary)
    if folder is None or not (folder / "plat_row_edges.geojson").is_file():
        return drawing, {"status": "unavailable", "reason": "No saved ROW context; source parcel preview retained."}
    def read(name):
        path = folder / name
        features = json.loads(path.read_text(encoding="utf-8"))["features"] if path.is_file() else []
        return gpd.GeoDataFrame.from_features(features, crs=4326) if features else gpd.GeoDataFrame(geometry=[], crs=4326)
    row = read("plat_row_edges.geojson")
    roads = read("plat_boc_centerlines.geojson")
    if roads.empty: roads = read("road_centerlines.geojson")  # Same rule as the pipeline, so saved and shown agree.
    from engine.sources.parcels.frontage import align_frontages
    return align_frontages(drawing, row, boundary, source_parcels=frame, road_centerlines=roads)


def saved_parcel_lines(folder, boundary):
    """Rebuild displayed parcel edges from preserved source and current saved ROW."""
    source = folder / "parcel_source.geojson"
    if not source.is_file(): source = folder / "parcels.geojson"
    features = json.loads(source.read_text(encoding="utf-8"))["features"]
    frame = gpd.GeoDataFrame.from_features(features, crs=4326) if features else gpd.GeoDataFrame(geometry=[], crs=4326)
    return display_with_row(frame, boundary, folder)[0]


# The files the displayed parcel lines are built from. A change to any of them makes the cached display stale.
DISPLAY_INPUTS = ("boundary.geojson", "parcel_source.geojson", "parcels.geojson", "plat_row_edges.geojson",
                  "plat_boc_centerlines.geojson", "road_centerlines.geojson")
DISPLAY_CACHE, DISPLAY_KEY = "parcel_display.geojson", "parcel_display.key"


@lru_cache(maxsize=1)
def logic_version():
    """A fingerprint of the parcel display and ROW cleanup code, so a cached display is rebuilt after either changes."""
    here = Path(__file__)
    return sha256(b"".join(path.read_bytes() for path in (here, here.with_name("frontage.py")))).hexdigest()[:16]


def _input_key(folder):
    parts = [logic_version()]
    for name in DISPLAY_INPUTS:
        path = folder / name
        stat = path.stat() if path.is_file() else None
        parts.append(f"{name}:{stat.st_size}:{stat.st_mtime_ns}" if stat else f"{name}:-")
    return sha256("|".join(parts).encode()).hexdigest()


def _write_atomic(path, data):
    temporary = path.with_name(f".{path.name}.{os.getpid()}.tmp")
    temporary.write_bytes(data)
    os.replace(temporary, path)


def cached_parcel_display(folder):
    """GeoJSON bytes of a saved run's displayed parcel lines, trimmed at ROW at most once per inputs and logic.

    A run written by the current cleanup code already saved exactly these lines as parcels.geojson, so they are
    served as they are. Older runs, or runs made before the cleanup code changed, are rebuilt once and cached.
    """
    folder = Path(folder)
    saved = folder / "parcels.geojson"
    try:
        recorded = json.loads((folder / "report.json").read_text(encoding="utf-8")).get("parcel_display", {})
    except (OSError, ValueError, AttributeError):
        recorded = {}
    if (recorded.get("logic_version") == logic_version() and saved.is_file()
            and (folder / "parcel_source.geojson").is_file()):
        return saved.read_bytes()
    key = _input_key(folder)
    cache, stamp = folder / DISPLAY_CACHE, folder / DISPLAY_KEY
    try:
        if stamp.read_text(encoding="utf-8") == key:
            return cache.read_bytes()
    except OSError:
        pass
    from engine.sources.parcels.service import query_boundary
    boundary = query_boundary(json.loads((folder / "boundary.geojson").read_text(encoding="utf-8")))
    data = saved_parcel_lines(folder, boundary).to_json(drop_id=True, na="null").encode()
    try:
        _write_atomic(cache, data)
        _write_atomic(stamp, key.encode())
    except OSError:
        pass  # A read-only run folder still gets its lines, only without the cache.
    return data


def preview_parcel_lines(frame, boundary, data):
    import re
    from engine.common.paths import PROJECT_ROOT
    key = data.get("context_run")
    folder = None
    if key is not None:
        if not isinstance(key, str) or not re.fullmatch(r"[0-9a-f]{32}", key):
            raise ValueError("Invalid saved run for parcel ROW preview.")
        folder = PROJECT_ROOT / "output" / "web_runs" / key
    return display_with_row(frame, boundary, folder)


def parcel_lines(frame, boundary):
    if frame.empty:
        return gpd.GeoDataFrame(geometry=[], crs=4326)
    area = boundary.to_crs(4326).union_all()
    rows = []
    def lines(geometry):
        if geometry.is_empty:
            return []
        if geometry.geom_type in {"LineString", "LinearRing"}:
            return [geometry] if geometry.length > 0 else []
        if geometry.geom_type in {"MultiLineString", "GeometryCollection"}:
            return [line for part in geometry.geoms for line in lines(part)]
        return []
    for _, row in frame.to_crs(4326).iterrows():
        original = row.geometry
        edges = original.boundary if original.geom_type in {"Polygon", "MultiPolygon"} else original
        parts = lines(edges.intersection(area))
        if not parts:
            continue
        item = row.to_dict()
        address_data = property_address(item.get("address"), item.get("house_number"))
        if item.get("house_number_source") in {"source_field", "parsed_site_address"}:
            address_data["house_number_source"] = item["house_number_source"]
        item.update(address_data)
        if original.geom_type in {"Polygon", "MultiPolygon"}:
            interior = original.intersection(area)
            if interior.geom_type in {"MultiPolygon", "GeometryCollection"}:
                polygons = [part for part in interior.geoms if part.geom_type in {"Polygon", "MultiPolygon"} and part.area > 0]
                interior = max(polygons, key=lambda part: part.area) if polygons else interior
            if interior.area > 0:
                anchor = interior.representative_point()
                item["label_lon"], item["label_lat"] = anchor.x, anchor.y
            else:
                item["label_lon"], item["label_lat"] = None, None
        else:
            try:
                anchor = Point(float(item.get("label_lon")), float(item.get("label_lat")))
                if anchor.is_empty or not area.covers(anchor):
                    item["label_lon"], item["label_lat"] = None, None
            except (ValueError, TypeError):
                item["label_lon"], item["label_lat"] = None, None
        item["geometry"] = parts[0] if len(parts) == 1 else MultiLineString(parts)
        item["display_geometry"] = "Original parcel edges clipped to the DA; DA cuts are not property edges"
        rows.append(item)
    return gpd.GeoDataFrame(rows, crs=4326) if rows else gpd.GeoDataFrame(geometry=[], crs=4326)
