import geopandas as gpd
import networkx as nx
import osmnx as ox
import pytest
from shapely.geometry import LineString, box

from engine.common.exporter import export_graphml
from engine.sources.osm_fetcher import fetch_road_network
from engine.roads.network import network_layers


def test_graph_query_uses_requested_preset_and_keeps_components(monkeypatch):
    boundary = box(0, 0, 1, 1)
    graph = nx.MultiDiGraph(crs="EPSG:4326")

    def fetch(polygon, **options):
        assert polygon.equals(boundary)
        assert options == dict(network_type="walk", simplify=True, retain_all=True,
                               truncate_by_edge=True)
        return graph

    monkeypatch.setattr(ox.graph, "graph_from_polygon", fetch)
    assert fetch_road_network(boundary, "walk") is graph
    assert ox.settings.use_cache


def test_network_layers_count_physical_streets_and_preserve_graph(tmp_path):
    boundary = gpd.GeoDataFrame(geometry=[box(0, 0, 1, 1)], crs=4326)
    graph = nx.MultiDiGraph(crs="EPSG:4326")
    for node, x, y in [(1, 0.5, 0.5), (2, -0.5, 0.5), (3, 0.5, 0.8), (4, 0.8, 0.5)]:
        graph.add_node(node, x=x, y=y)
    for node in (2, 3, 4):
        graph.add_edge(1, node, osmid=10 + node, oneway=node == 4)
        if node != 4:
            graph.add_edge(node, 1, osmid=10 + node, oneway=False)
    graph.add_edge(1, 2, osmid=20, oneway=True,
                   geometry=LineString([(0.5, 0.5), (0.2, 0.7), (-0.5, 0.5)]))

    nodes, intersections, directed, physical = network_layers(graph, boundary)
    assert set(nodes.osm_node_id) == {1, 3, 4}
    assert intersections.osm_node_id.tolist() == [1]
    assert set(directed.u) == {1, 2, 3}
    assert len(directed) == 6
    assert sorted(physical.osmid) == [12, 13, 14, 20]
    assert boundary.geometry.iloc[0].covers(physical.union_all())
    assert graph.nodes[2]["x"] == -0.5 and graph.has_edge(2, 1)
    assert "geometry" not in graph.edges[2, 1, 0]

    path = tmp_path / "road_network.graphml"
    export_graphml(path, graph)
    loaded = ox.io.load_graphml(path)
    assert set(graph.edges(keys=True)) == set(loaded.edges(keys=True))
    assert loaded.edges[1, 4, 0]["oneway"]


def test_network_query_surfaces_service_failure(monkeypatch):
    def fail(*args, **kwargs):
        raise TimeoutError("service timed out")

    monkeypatch.setattr(ox.graph, "graph_from_polygon", fail)
    with pytest.raises(RuntimeError, match="service timed out"):
        fetch_road_network(box(0, 0, 1, 1))


def test_map_extract_graph_uses_highways_and_keeps_oneway(tmp_path):
    source = tmp_path / "extract.osm"
    source.write_text("""<osm version="0.6">
      <node id="1" lon="0.1" lat="0.1"/>
      <node id="2" lon="0.2" lat="0.1"/>
      <node id="3" lon="0.2" lat="0.2"/>
      <way id="4"><nd ref="1"/><nd ref="2"/>
        <tag k="highway" v="residential"/><tag k="oneway" v="yes"/>
        <tag k="name" v="Example Road"/>
      </way>
      <way id="5"><nd ref="2"/><nd ref="3"/>
        <tag k="railway" v="rail"/>
      </way>
    </osm>""", encoding="utf-8")
    graph = fetch_road_network(box(0, 0, 1, 1), xml_path=source)
    assert set(graph.nodes) == {1, 2}
    assert list(graph.edges()) == [(1, 2)]
    assert graph.edges[1, 2, 0]["name"] == "Example Road"
    assert graph.edges[1, 2, 0]["osmid"] == 4
