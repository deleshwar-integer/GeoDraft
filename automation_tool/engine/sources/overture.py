"""Collect and reconcile supplementary geographic evidence."""
import re

import geopandas as gpd
from pandas import concat, isna
from shapely import STRtree, from_wkb


def processing_area(boundary, crs, margin_m=30):
    return gpd.GeoDataFrame(
        geometry=boundary.to_crs(crs).buffer(margin_m), crs=crs
    ).to_crs(4326)


def fetch_overture(kind, boundary, *, connection=None, release=None):
    if connection is None:
        import overturemaps

    rows = []
    bbox = tuple(boundary.to_crs(4326).total_bounds)
    mask = boundary.to_crs(4326).union_all()
    if connection is None:
        reader = overturemaps.record_batch_reader(kind, bbox, connect_timeout=10, request_timeout=25)
    else:
        west, south, east, north = bbox
        overlap = "bbox.xmin <= ? AND bbox.ymin <= ? AND bbox.xmax >= ? AND bbox.ymax >= ?"
        bounds = [east, north, west, south]
        index = f"https://stac.overturemaps.org/{release}/collections.parquet"
        files = connection.execute(
            "SELECT assets.aws.alternate.s3.href FROM read_parquet(?) "
            "WHERE collection = ? AND type = 'Feature' AND " + overlap,
            [index, kind, *bounds],
        ).fetchall()
        paths = [path for (path,) in files if path]
        if not paths:
            return gpd.GeoDataFrame(geometry=[], crs=4326)
        road_filter = " AND subtype = 'road'" if kind == "segment" else ""
        reader = connection.execute(
            "SELECT * EXCLUDE (geometry), ST_AsWKB(geometry) AS geometry "
            "FROM read_parquet(?, hive_partitioning=true) WHERE " + overlap + road_filter,
            [paths, *bounds],
        ).to_arrow_reader()
    if reader is None:
        return gpd.GeoDataFrame(geometry=[], crs=4326)
    with reader:
        for batch in reader:
            for item in batch.to_pylist():
                if kind == "segment" and item.get("subtype") != "road":
                    continue
                geom = from_wkb(item["geometry"])
                if geom is None or geom.is_empty or not geom.is_valid or not geom.intersects(mask):
                    continue
                sources = item.get("sources") or []
                osm_ids = []
                for source in sources:
                    record = re.fullmatch(r"w(\d+)(?:@\d+)?", source.get("record_id") or "")
                    if record and source.get("dataset") == "OpenStreetMap":
                        osm_ids.append(record[1])
                level_rules = item.get("level_rules") or []
                levels = {rule["value"] for rule in level_rules
                          if rule.get("between") in (None, [0, 1]) and rule.get("value") is not None}
                width_rules = item.get("width_rules") or []
                full_width = [rule["value"] for rule in width_rules
                              if rule.get("between") in (None, [0, 1]) and rule.get("value") is not None]
                widths = sorted(set(full_width))
                rows.append({
                    "source": "Overture Maps", "source_id": item["id"],
                    "source_version": item.get("version"), "source_osm_ways": osm_ids,
                    "source_datasets": sorted({source["dataset"] for source in sources
                                               if source.get("dataset")}),
                    "overture_release": release,
                    "highway": item.get("class"), "name": (item.get("names") or {}).get("primary"),
                    "overture_width": ";".join(map(str, widths)) if widths else None,
                    "scoped_width_available": len(full_width) < len(width_rules),
                    "layer": str(next(iter(levels))) if len(levels) == 1 else None,
                    "geometry": geom,
                })
    return (gpd.GeoDataFrame(rows, geometry="geometry", crs=4326) if rows
            else gpd.GeoDataFrame(geometry=[], crs=4326))


def fetch_overture_drafting(boundary):
    import duckdb
    import requests

    response = requests.get("https://stac.overturemaps.org/catalog.json", timeout=25)
    response.raise_for_status()
    release = response.json().get("latest")
    if not isinstance(release, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+", release):
        raise ValueError("Overture catalog did not provide a valid release identifier.")
    with duckdb.connect() as connection:
        connection.execute("INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs;")
        connection.execute("SET s3_region='us-west-2'; SET http_timeout=30;")
        print(f"[2/5] Fetching Overture road centerlines ({release})...", flush=True)
        roads = fetch_overture("segment", boundary, connection=connection, release=release)
        print("[3/5] Fetching Overture building footprints...", flush=True)
        buildings = fetch_overture("building", boundary, connection=connection, release=release)
    return roads, buildings, release


def reconcile(primary, supplemental, crs, *, roads):
    """Prefer OSM geometry and avoid adding substantially coincident features."""
    primary = primary.to_crs(4326).reset_index(drop=True).copy()
    supplemental = supplemental.to_crs(4326)
    primary["source"] = "OpenStreetMap"
    if "osm_id" in primary:
        primary["osm_id"] = primary["osm_id"].map(lambda value: None if isna(value) else str(value))
    if supplemental.empty:
        return primary
    if roads:
        primary["overture_width"] = None
        primary["width_source_id"] = None
    original = primary.to_crs(crs)
    supplemental_metric = supplemental.to_crs(crs)
    tree = STRtree(original.geometry.to_list())
    osm_ids = {str(value) for value in original.get("osm_id", []) if not isna(value)}
    keep = []
    for position, (_, row) in enumerate(supplemental_metric.iterrows()):
        geom = row.geometry
        overlap = False
        for match in tree.query(geom.buffer(3) if roads else geom):
            other = original.geometry.iloc[match]
            if roads:
                overlap = geom.intersection(other.buffer(3)).length >= 0.85 * geom.length
            else:
                overlap = geom.intersection(other).area >= 0.8 * min(geom.area, other.area)
            if overlap:
                if (roads and geom.intersection(other.buffer(3)).length >= 0.9 * other.length
                        and geom.length >= 0.9 * other.length and row.overture_width is not None):
                    index = primary.index[match]
                    current = primary.at[index, "overture_width"] if "overture_width" in primary else None
                    if isna(current):
                        primary.at[index, "overture_width"] = row.overture_width
                        primary.at[index, "width_source_id"] = row.source_id
                    elif current != row.overture_width:
                        primary.at[index, "overture_width"] = f"{current};{row.overture_width}"
                break
        if not overlap and not osm_ids.intersection(row.source_osm_ways):
            keep.append(position)
    return gpd.GeoDataFrame(concat([primary, supplemental.iloc[keep]], ignore_index=True),
                            geometry="geometry", crs=4326)


def collect_supplemental(boundary, crs, roads, buildings, report, *, include_buildings=False):
    coverage = report.setdefault("source_coverage", {})
    coverage["overture_transportation"] = "unavailable"
    coverage["overture_buildings"] = "unavailable" if include_buildings else "disabled"
    for kind, key in (("segment", "overture_transportation"), ("building", "overture_buildings")):
        if kind == "building" and not include_buildings:
            continue
        try:
            extra = fetch_overture(kind, boundary)
            if kind == "segment":
                roads = reconcile(roads, extra, crs, roads=True)
            else:
                buildings = reconcile(buildings, extra, crs, roads=False)
            coverage[key] = "retrieved" if len(extra) else "empty"
        except ImportError:
            coverage[key] = "client_unavailable"
            report["warnings"].append("Overture client unavailable. Supplementary data was skipped.")
        except Exception as exc:
            report["warnings"].append(f"Overture {kind} retrieval failed: {exc}")
    return roads, buildings
