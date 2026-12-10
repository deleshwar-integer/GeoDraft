"""Prepare clipped street-network layers without altering graph topology."""
import geopandas as gpd
import osmnx as ox
from pandas import concat

from engine.roads.processor import clip_features


def network_layers(graph, boundary):
    polygon = boundary.geometry.iloc[0] if len(boundary) == 1 else None
    if polygon is not None and polygon.geom_type == "MultiPolygon":
        nodes_by_area = {}
        for node, attrs in graph.nodes(data=True):
            if "boundary_area" in attrs:
                nodes_by_area.setdefault(attrs["boundary_area"], []).append(node)
        if nodes_by_area:
            layers = [
                _network_layers(
                    graph.subgraph(nodes),
                    gpd.GeoDataFrame(geometry=[polygon.geoms[index - 1]], crs=boundary.crs),
                )
                for index, nodes in nodes_by_area.items()
            ]
            return tuple(gpd.GeoDataFrame(concat(parts), crs=boundary.crs)
                         for parts in zip(*layers))
    return _network_layers(graph, boundary)


def _network_layers(graph, boundary):
    crs = graph.graph["crs"]
    empty = gpd.GeoDataFrame(geometry=[], crs=crs).to_crs(4326)
    if graph.number_of_edges() == 0:
        return empty, empty, empty, empty

    nodes, edges = ox.convert.graph_to_gdfs(graph)
    # OSMnx street counts include incident physical streets across the boundary
    # when available. A three-arm threshold excludes through-nodes and dead ends.
    if "street_count" not in nodes or nodes["street_count"].isna().any():
        nodes["street_count"] = nodes.index.map(ox.stats.count_streets_per_node(graph))
    nodes.index.name = "graph_node_id" if "osm_node_id" in nodes else "osm_node_id"
    nodes = clip_features(nodes.reset_index(), boundary)
    intersections = nodes.loc[nodes["street_count"] >= 3].copy()

    directed = clip_features(edges.reset_index(), boundary)
    physical_graph = ox.convert.to_undirected(graph)
    physical = ox.convert.graph_to_gdfs(physical_graph, nodes=False)
    physical = clip_features(physical, boundary)
    return nodes, intersections, directed, physical
