"""Fetch mapped OSM features through OSMnx's Overpass client."""
from os import environ
from pathlib import Path
from time import sleep
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

import geopandas as gpd
import networkx as nx
import osmnx as ox
import requests
from osmnx._errors import InsufficientResponseError
from shapely.geometry import Point


def _check_overpass_response(response, *args, **kwargs):
    response.raise_for_status()
    if not response.request.url.endswith("/interpreter"):
        return
    document = response.json()
    if not isinstance(document, dict) or "elements" not in document:
        raise ValueError("Overpass returned an unexpected response")
    if document.get("remark"):
        raise RuntimeError(f"Overpass reported: {document['remark']}")


def configure_overpass():
    # Surface server errors immediately so the CLI can try the fallback.
    ox.settings.requests_timeout = max(1, int(environ.get("GIS_OVERPASS_TIMEOUT", "30")))
    ox.settings.overpass_url = environ.get("GIS_OVERPASS_URL", ox.settings.overpass_url)
    ox.settings.cache_folder = environ.get("GIS_OVERPASS_CACHE", str(ox.settings.cache_folder))
    ox.settings.use_cache = True
    ox.settings.requests_kwargs = {"hooks": {"response": _check_overpass_response}}


def _overpass_call(operation, *args, **kwargs):
    attempts = max(1, min(4, int(environ.get("GIS_OVERPASS_ATTEMPTS", "2"))))
    for index in range(attempts):
        try:
            return operation(*args, **kwargs)
        except requests.RequestException as exc:
            status = exc.response.status_code if exc.response is not None else None
            if index + 1 == attempts or (status is not None and status not in {429, 500, 502, 503, 504}):
                raise
            sleep(2 ** index)


def download_map_xml(boundary, path):
    """Download the official OSM map extract for the boundary's bounding box."""
    bbox = ",".join(str(value) for value in boundary.to_crs(4326).total_bounds)
    try:
        response = requests.get(
            "https://api.openstreetmap.org/api/0.6/map",
            params={"bbox": bbox}, timeout=30,
            headers={"User-Agent": "telecom-gis-poc/1.0 (local GIS extraction)"},
        )
        response.raise_for_status()
        path.write_bytes(response.content)
    except requests.RequestException as exc:
        raise RuntimeError(f"OpenStreetMap map API request failed: {exc}") from exc


def _fetch(boundary, tag, geometry_types, xml_path):
    polygon = boundary.to_crs(4326).union_all()
    try:
        if xml_path is None:
            features = _overpass_call(ox.features_from_polygon, polygon, {tag: True})
        else:
            features = ox.features_from_xml(xml_path, polygon=polygon, tags={tag: True})
    except InsufficientResponseError as exc:
        # OSMnx also raises this exception for malformed server responses.
        if str(exc).startswith("No matching features."):
            return gpd.GeoDataFrame(geometry=[], crs=4326)
        raise RuntimeError(f"OpenStreetMap {tag} query failed: {exc}") from exc
    except Exception as exc:
        raise RuntimeError(f"OpenStreetMap {tag} query failed: {exc}") from exc

    features = features.loc[
        features[tag].notna() & features.geom_type.isin(geometry_types)
        & features.is_valid
    ].copy()
    features["osm_type"] = features.index.get_level_values(0)
    features["osm_id"] = features.index.get_level_values(1)
    return features.reset_index(drop=True)


def fetch_roads(boundary, *, xml_path=None):
    return _fetch(boundary, "highway", {"LineString", "MultiLineString"}, xml_path)


def fetch_buildings(boundary, *, xml_path=None):
    return _fetch(boundary, "building", {"Polygon", "MultiPolygon"}, xml_path)

NETWORK_TYPES = ("all", "all_public", "bike", "drive", "drive_service", "walk")


def fetch_road_network(boundary_polygon, network_type="all", *, xml_path=None):
    """Return an OSMnx directed network for a WGS84 polygon."""
    if network_type not in NETWORK_TYPES:
        raise ValueError(f"Unsupported network type: {network_type}")
    if (boundary_polygon.geom_type not in {"Polygon", "MultiPolygon"}
            or boundary_polygon.is_empty or not boundary_polygon.is_valid):
        raise ValueError("Road network query requires a valid WGS84 polygon")
    west, south, east, north = boundary_polygon.bounds
    if not (-180 <= west <= east <= 180 and -90 <= south <= north <= 90):
        raise ValueError("Road network boundary must use EPSG:4326 longitude/latitude")
    ox.settings.use_cache = True

    try:
        if xml_path is not None:
            if network_type != "all":
                raise ValueError("The map API graph fallback supports only network type 'all'")
            return _road_network_from_xml(xml_path, boundary_polygon)
        return _overpass_call(
            ox.graph.graph_from_polygon, boundary_polygon, network_type=network_type, simplify=True,
            retain_all=True, truncate_by_edge=True,
        )
    except InsufficientResponseError as exc:
        if str(exc).startswith("No data elements in server response."):
            return nx.MultiDiGraph(crs="EPSG:4326")
        raise RuntimeError(f"OpenStreetMap road network query failed: {exc}") from exc
    except Exception as exc:
        raise RuntimeError(f"OpenStreetMap road network query failed: {exc}") from exc


def _road_network_from_xml(xml_path, polygon):
    # The map API includes unrelated ways. Keep only active linear highways.
    extract = ET.parse(xml_path)
    root = extract.getroot()
    if root.tag != "osm":
        raise ValueError("Expected an OpenStreetMap XML extract")
    node_ids = set()
    for way in root.findall("way"):
        tags = {tag.attrib["k"]: tag.attrib["v"] for tag in way.findall("tag")}
        highway = tags.get("highway")
        if not highway or tags.get("area") == "yes" or highway in {
            "abandoned", "construction", "planned", "proposed", "raceway",
            "razed", "rest_area", "services",
        }:
            root.remove(way)
        else:
            node_ids.update(node.attrib["ref"] for node in way.findall("nd"))
    if not node_ids:
        return nx.MultiDiGraph(crs="EPSG:4326")
    for node in root.findall("node"):
        if node.attrib["id"] not in node_ids:
            root.remove(node)
    with TemporaryDirectory() as temporary:
        filtered_path = Path(temporary) / "highways.osm"
        extract.write(filtered_path, encoding="utf-8", xml_declaration=True)
        graph = ox.graph.graph_from_xml(filtered_path, simplify=False, retain_all=True)
    street_counts = ox.stats.count_streets_per_node(graph)
    graph = ox.simplification.simplify_graph(graph)
    if not any(polygon.covers(Point(node["x"], node["y"]))
               for _, node in graph.nodes(data=True)):
        # Retain the graph so crossing ways can still be clipped for display.
        nx.set_node_attributes(graph, street_counts, "street_count")
        return graph
    graph = ox.truncate.truncate_graph_polygon(graph, polygon, truncate_by_edge=True)
    nx.set_node_attributes(graph, street_counts, "street_count")
    return graph
