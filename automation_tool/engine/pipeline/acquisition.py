"""Acquire OpenStreetMap roads, buildings and the street network for a boundary."""
from pathlib import Path

import geopandas as gpd
import networkx as nx
from pandas import concat

from engine.cad.crs import metric_crs
from engine.sources.osm_fetcher import download_map_xml, fetch_buildings, fetch_road_network, fetch_roads
from engine.sources.overture import processing_area


def fetch_network(boundary, network_type, xml_path, report):
    polygon = boundary.union_all()
    report.update(network_source="Overpass via OSMnx", network_status="success")
    try:
        return fetch_road_network(polygon, network_type)
    except RuntimeError as exc:
        report["warnings"].append(str(exc))

    if network_type == "all":
        try:
            if not xml_path.exists():
                download_map_xml(boundary, xml_path)
            graph = fetch_road_network(polygon, network_type, xml_path=xml_path)
            report.update(network_source="OpenStreetMap map API XML via OSMnx",
                          network_status="incomplete")
            warning = "The street network uses a bounding-box extract and may omit ways near the boundary."
            report["warnings"].append(warning)
            print(f"Warning: {warning}", flush=True)
            return graph
        except RuntimeError as exc:
            report["warnings"].append(str(exc))

    report.update(network_source=None, network_status="unavailable")
    warning = "Street network unavailable. See report.json for the acquisition error."
    report["warnings"].append(warning)
    print(f"Warning: {warning}", flush=True)
    return None


def fetch_zone(boundary, network_type, xml_path, report):
    report["retrieval_method"] = "Overpass via OSMnx"
    feature_area = processing_area(boundary, metric_crs(boundary))
    building_stage = "[3/5] Fetching building footprints..."
    print("[2/5] Fetching OpenStreetMap roads...", flush=True)
    roads = None
    try:
        roads = fetch_roads(feature_area)
        print(building_stage, flush=True)
        buildings = fetch_buildings(feature_area)
    except RuntimeError as exc:
        warning = f"{exc}. Trying the official OpenStreetMap map API."
        report["warnings"].append(warning)
        print(warning, flush=True)
        report["retrieval_method"] = "OpenStreetMap map API XML via OSMnx"
        buildings = None
        try:
            download_map_xml(feature_area, xml_path)
        except RuntimeError as xml_error:
            report["warnings"].append(str(xml_error))
        if xml_path.is_file():
            if roads is None:
                try:
                    roads = fetch_roads(feature_area, xml_path=xml_path)
                except RuntimeError as road_error:
                    report["warnings"].append(str(road_error))
            print(building_stage, flush=True)
            try:
                buildings = fetch_buildings(feature_area, xml_path=xml_path)
            except RuntimeError as building_error:
                report["warnings"].append(str(building_error))
        if roads is None or buildings is None:
            report["retrieval_method"] = "Partial OpenStreetMap evidence"
        if roads is None:
            roads = gpd.GeoDataFrame(geometry=[], crs=4326)
        if buildings is None:
            buildings = gpd.GeoDataFrame(geometry=[], crs=4326)

    print(f"Fetching directed street network ({network_type})...", flush=True)
    graph = fetch_network(boundary, network_type, xml_path, report)
    return roads, buildings, graph


def fetch_areas(boundary, network_type, temporary, report, *, prefer_plat_xml=False):
    polygon = boundary.geometry.iloc[0]
    if polygon.geom_type == "Polygon":
        xml_path = Path(temporary) / "extract.osm"
        if prefer_plat_xml and network_type == "all":
            feature_area = processing_area(boundary, metric_crs(boundary))
            west, south, east, north = feature_area.total_bounds
            if (east - west) * (north - south) <= 0.02:
                print("[2/5] Fetching the selected area from the OpenStreetMap map API...", flush=True)
                try:
                    download_map_xml(feature_area, xml_path)
                    roads = fetch_roads(feature_area, xml_path=xml_path)
                    print("[3/5] Reading building footprints from the same OpenStreetMap extract...", flush=True)
                    buildings = fetch_buildings(feature_area, xml_path=xml_path)
                    graph = fetch_road_network(polygon, network_type, xml_path=xml_path)
                except RuntimeError as error:
                    report["warnings"].append(str(error))
                else:
                    report.update(retrieval_method="OpenStreetMap map API XML via OSMnx",
                                  network_source="OpenStreetMap map API XML via OSMnx",
                                  network_status="incomplete")
                    report["warnings"].append(
                        "The routing graph uses a bounding-box extract and may omit ways near the boundary."
                    )
                    return roads, buildings, graph
        return fetch_zone(boundary, network_type, xml_path, report)

    road_layers, building_layers, graphs, zone_reports = [], [], [], []
    for index, part in enumerate(polygon.geoms, 1):
        area = gpd.GeoDataFrame(geometry=[part], crs=boundary.crs)
        zone_report = {"warnings": []}
        print(f"Fetching disconnected area {index}/{len(polygon.geoms)}...", flush=True)
        roads, buildings, graph = fetch_zone(
            area, network_type, Path(temporary) / f"area_{index}.osm", zone_report)
        road_layers.append(roads)
        building_layers.append(buildings)
        zone_reports.append(zone_report)
        report["warnings"].extend(zone_report["warnings"])
        if graph is not None:
            nx.set_node_attributes(graph, index, "boundary_area")
            nx.set_node_attributes(graph, {node: node for node in graph}, "osm_node_id")
            graphs.append(graph)

    for field in ("retrieval_method", "network_source"):
        values = {zone[field] for zone in zone_reports}
        report[field] = values.pop() if len(values) == 1 else "Mixed sources by area"
    statuses = {zone["network_status"] for zone in zone_reports}
    report["network_status"] = statuses.pop() if len(statuses) == 1 else "incomplete"
    # Keep graphs independent even where OSMnx returns shared buffer nodes.
    graph = nx.disjoint_union_all(graphs) if graphs else None

    def combine(layers):
        available = [frame for frame in layers if not frame.empty]
        return gpd.GeoDataFrame(concat(available, ignore_index=True), crs=boundary.crs) if available else layers[0]

    return combine(road_layers), combine(building_layers), graph
