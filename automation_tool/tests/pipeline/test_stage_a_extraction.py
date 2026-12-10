import json
import sys
from hashlib import sha256
from math import atan2, degrees, dist
from xml.etree import ElementTree
from zipfile import ZipFile

import ezdxf
import geopandas as gpd
import networkx as nx
import pytest
from shapely.geometry import LineString, MultiPolygon, box, mapping

from engine.pipeline import acquisition, cli, engineering_export
from engine.engineering.layers import LAYERS
from engine.visualization.preview import render_saved_preview


@pytest.mark.parametrize("multiple", [False, True])
def test_existing_cli_and_disconnected_zones_are_extracted_offline(monkeypatch, tmp_path, multiple):
    from engine.boundary.core import load_boundary

    sample = "data/sample_boundary.geojson"
    first = load_boundary(sample).geometry.iloc[0]
    second = box(77.225, 28.63, 77.227, 28.632)
    if multiple:
        path = tmp_path / "zones.geojson"
        base_point = [77.22, 28.631]
        path.write_text(json.dumps({
            "type": "Feature",
            "properties": {"cad_base_point": base_point},
            "geometry": mapping(MultiPolygon([first, second])),
        }), encoding="utf-8")
    else:
        path = sample
    output = tmp_path / "results"
    fetches = []
    # Emit the same OSM way in both responses. The feature should only be exported once.
    line = LineString([(77.214, 28.631), (77.228, 28.631)])
    roads = gpd.GeoDataFrame({"osm_type": ["way"], "osm_id": [101], "highway": ["residential"]}, geometry=[line], crs=4326)
    buildings = gpd.GeoDataFrame({"osm_type": ["way"], "osm_id": [201]},
                                 geometry=[box(77.216, 28.6305, 77.2162, 28.6307)], crs=4326)

    def fetch_graph(polygon, network_type):
        fetches.append((polygon, network_type))
        west, south, east, north = polygon.bounds
        y = (south + north) / 2
        graph = nx.MultiDiGraph(crs="EPSG:4326", simplified=True)
        graph.add_node(7, x=west + .0001, y=y, street_count=1)
        graph.add_node(8, x=east - .0001, y=y, street_count=1)
        graph.add_edge(7, 8, osmid=101, length=100)
        return graph

    monkeypatch.setattr(cli, "configure_overpass", lambda: None)
    monkeypatch.setattr(cli, "collect_supplemental",
                        lambda boundary, crs, roads, buildings, report, **kwargs: (roads, buildings))
    monkeypatch.setattr(acquisition, "fetch_roads", lambda boundary: roads)
    monkeypatch.setattr(acquisition, "fetch_buildings", lambda boundary: buildings)
    monkeypatch.setattr(acquisition, "fetch_road_network", fetch_graph)
    args = ["main.py", "--boundary", str(path), "--output", str(output), "--network-type", "walk"]
    if multiple:
        config = tmp_path / "cad.json"
        config.write_text(json.dumps({"target_crs": "EPSG:32643", "drawing_unit": "foot",
                                      "insertion_base": [25, 40], "reference_circle": True,
                                      "reference": {"lonlat": base_point, "drawing_xy": [500, 1000]}}),
                          encoding="utf-8")
        args.extend(["--cad-options", str(config)])
    else:
        args.extend(["--target-crs", "EPSG:32643", "--drawing-unit", "metre"])
    monkeypatch.setattr(sys, "argv", args)
    assert cli.main() == 0
    report = json.loads((output / "report.json").read_text(encoding="utf-8"))
    assert report["road_feature_count"] == 1
    assert report["building_feature_count"] == 1
    assert report["network_type"] == "walk"
    assert report["network_status"] == "success"
    assert report["road_graph_node_count"] == (4 if multiple else 2)
    assert len(fetches) == (2 if multiple else 1)
    assert all(polygon.geom_type == "Polygon" and mode == "walk" for polygon, mode in fetches)
    graph = nx.read_graphml(output / "road_network.graphml").to_undirected()
    assert nx.number_connected_components(graph) == len(fetches)
    assert report["directed_edge_count"] == len(fetches)
    assert (output / "preview.html").is_file()
    original = json.loads((output / "road_measurements.json").read_text(encoding="utf-8"))
    assert original["roads"]["way/101"]["width"] is None
    assert len(json.loads((output / "road_centerlines.geojson").read_bytes())["features"]) == 1

    options = tmp_path / "review.json"
    options.write_text(json.dumps({"roads": {"way/101": {"width": "20 ft"}}}), encoding="utf-8")
    reviewed = tmp_path / "reviewed"
    monkeypatch.setattr(sys, "argv", ["main.py", "--review-from", str(output),
                                      "--output", str(reviewed), "--engineering-options", str(options)])
    assert cli.main() == 0
    assert len(fetches) == (2 if multiple else 1)
    result = json.loads((reviewed / "road_measurements.json").read_text(encoding="utf-8"))
    assert result["roads"]["way/101"]["width"]["m"] == 6.096
    assert (reviewed / "road_network.graphml").read_bytes() == (output / "road_network.graphml").read_bytes()

    coverage = box(77.2168, 28.6308, 77.2174, 28.6312)
    edge = LineString([(77.2168, 28.63103), (77.217, 28.63105),
                       (77.2172, 28.63108), (77.2174, 28.63109)])
    evidence = {
        "road_edge_evidence": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "properties": {}, "geometry": mapping(coverage)},
            {"type": "Feature", "properties": {"source": "Test orthophoto", "source_type": "imagery"},
             "geometry": mapping(edge)},
        ]},
        "find_road_edge_sources": True,
    }
    options.write_text(json.dumps(evidence), encoding="utf-8")
    corrected = tmp_path / "corrected"
    queried = []

    def find_sources(boundary):
        queried.append(boundary.total_bounds)
        return {"road_edge": {"status": "no_candidates", "candidates": []}}

    monkeypatch.setattr(engineering_export, "find_sources", find_sources)
    monkeypatch.setattr(sys, "argv", ["main.py", "--review-from", str(reviewed),
                                      "--output", str(corrected), "--engineering-options", str(options)])
    assert cli.main() == 0
    assert len(queried) == 1
    assert len(fetches) == (2 if multiple else 1)
    correction = gpd.read_file(corrected / "observed_road_edges.geojson")
    assert len(correction) == 1
    assert correction.iloc[0]["source_type"] == "imagery"
    assert correction.geometry.iloc[0].hausdorff_distance(edge) < 1e-8
    left = gpd.read_file(corrected / "road_left_edges.geojson")
    assert not left.empty
    assert left.union_all().intersection(coverage.buffer(-1e-8)).is_empty
    cad_edges = ezdxf.readfile(corrected / "da_drafting.dxf").modelspace().query(
        'LWPOLYLINE[layer=="OBSERVED_ROAD_EDGES"]')
    assert len(cad_edges) == 1 and len(cad_edges[0]) == len(edge.coords)
    assert json.loads((corrected / "report.json").read_bytes())["observed_road_edge_count"] == 1
    for preview in ((corrected / "preview.html").read_text(encoding="utf-8"),
                    render_saved_preview(corrected, LAYERS)):
        assert "Surveyed or traced road edges" in preview
        assert "USGS aerial (U.S.)" not in preview
        assert "aerial-review-basemap" in preview
        assert "Edge ID" in preview
    corrected_report = json.loads((corrected / "road_measurements.json").read_bytes())
    assert corrected_report["roads"]["way/101"]["width"]["m"] == 6.096

    original_base_id = report["cad_base_point"]["id"]
    for folder in (output, reviewed):
        drawing = ezdxf.readfile(folder / "da_drafting.dxf")
        markers = drawing.modelspace().query('POINT[layer=="GEO_BASE_POINT"]')
        assert len(markers) == 1
        insertion = (25, 40, 0) if multiple else (0, 0, 0)
        assert tuple(drawing.header["$INSBASE"]) == insertion
        assert tuple(drawing.modelspace().dxf.insert_base) == insertion
        boundary = json.loads((folder / "boundary.geojson").read_bytes())
        properties = boundary["features"][0]["properties"]
        assert properties["geo_base_point"]["id"] == original_base_id
        if multiple:
            assert properties["cad_base_point"] == base_point
        metadata = json.loads((folder / "cad_georeference.json").read_bytes())
        base = metadata["base_point"]
        assert base["id"] == original_base_id
        assert metadata["selected"]["id"] == report["cad_coordinate_system"]["selected"]["id"]
        xy = base["drawing_x"], base["drawing_y"]
        assert tuple(markers[0].dxf.location) == (*xy, 0)
        settings = metadata["drawing"]
        north_x, north_y = settings["wcs_true_north_point_xy"]
        assert dist(xy, (north_x, north_y)) * settings["metres_per_unit"] == pytest.approx(10)
        angle = degrees(atan2(north_y - xy[1], north_x - xy[0])) % 360
        assert angle == pytest.approx(settings["wcs_true_north_angle_deg_at_base"], abs=1e-7)
        with ZipFile(folder / "cad_autocad.zip") as package:
            dxf = package.read("da_drafting.dxf")
            assert dxf == (folder / "da_drafting.dxf").read_bytes()
            assert sha256(dxf).hexdigest() == metadata["dxf_sha256"]
            assert json.loads(package.read("cad_georeference.json")) == metadata
            kml_bytes = package.read("cad_base_point.kml")
            assert kml_bytes.startswith(b'<?xml version="1.0" encoding="UTF-8"?>\r\n')
            assert b"\n" not in kml_bytes.replace(b"\r\n", b"")
            kml = ElementTree.fromstring(kml_bytes)
            namespace = {"kml": "http://www.opengis.net/kml/2.2"}
            placemark = kml.find("kml:Document/kml:Placemark", namespace)
            assert placemark.findtext("kml:name", namespaces=namespace) == base["label"]
            assert placemark.find("kml:LookAt", namespace) is None
            coordinates = placemark.findtext("kml:Point/kml:coordinates", namespaces=namespace)
            assert tuple(map(float, coordinates.split(","))) == pytest.approx(
                (base["latitude"], base["longitude"], 0), abs=1e-13, rel=0
            )
            guide = package.read("AutoCAD Geolocation.txt").decode()
            assert metadata["selected"]["id"] in guide
            assert f"INSUNITS {drawing.units}" in guide
            assert f"{xy[0]:.8f},{xy[1]:.8f},0" in guide
            assert f"{north_x:.8f},{north_y:.8f},0" in guide
        assert drawing.modelspace().query('LWPOLYLINE[layer=="BUILDINGS"]')
        if multiple:
            assert tuple(markers[0].dxf.location) == (500, 1000, 0)
            assert drawing.units == 2
            assert metadata["selected"]["id"] == "EPSG:32643"
            assert len(drawing.modelspace().query('LWPOLYLINE[layer=="GEO_MEASUREMENTS"]')) == 1
            assert (folder / "reference_circle.geojson").is_file()
        preview = (folder / "preview.html").read_text(encoding="utf-8")
        assert "CAD base point" in preview
        assert (" ft long" if multiple else " m long") in preview
