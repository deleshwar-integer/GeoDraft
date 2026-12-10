"""Run explicitly from the project root with python -m tests.manual_osm."""
import json
from pathlib import Path
import subprocess
import sys

import osmnx as ox
from shapely.geometry import shape


def main():
    output = Path("output/integration")
    subprocess.run(
        [sys.executable, "main.py", "--boundary", "data/sample_boundary.geojson",
         "--target-crs", "EPSG:32643", "--drawing-unit", "metre", "--output", str(output)], check=True,
    )

    def read(name):
        return json.loads((output / name).read_text(encoding="utf-8"))

    boundary = shape(read("boundary.geojson")["features"][0]["geometry"])
    report = read("report.json")
    assert report["status"] == "success"
    assert report["boundary_area_km2"] > 0
    assert report["mapped_road_line_length_km"] > 0
    for layer in ("road", "building"):
        features = read(f"{layer}s.geojson")["features"]
        assert len(features) == report[f"{layer}_feature_count"] > 0
        for feature in features:
            geometry = shape(feature["geometry"])
            assert geometry.is_valid and boundary.buffer(1e-10).covers(geometry)
    assert report["network_status"] in {"success", "incomplete"}
    graph = ox.io.load_graphml(output / "road_network.graphml")
    assert graph.is_directed() and graph.is_multigraph()
    assert graph.number_of_nodes() == report["road_graph_node_count"] > 0
    assert graph.number_of_edges() == report["directed_edge_count"] > 0
    assert report["mapped_physical_road_length_km"] > 0
    assert len(read("intersections.geojson")["features"]) == report["intersection_candidate_count"]
    for filename in ("road_nodes.geojson", "intersections.geojson", "road_edges.geojson"):
        features = read(filename)["features"]
        assert features
        for feature in features:
            geometry = shape(feature["geometry"])
            assert geometry.is_valid and boundary.buffer(1e-10).covers(geometry)
    html = (output / "preview.html").read_text(encoding="utf-8")
    assert "Road network nodes" in html and "Intersection candidates" in html


if __name__ == "__main__":
    main()
