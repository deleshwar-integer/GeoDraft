"""Regression test for exporting only the selected layers from existing CAD drawings."""
from hashlib import sha256
from io import BytesIO, StringIO
import json
from zipfile import ZipFile

import ezdxf
import pytest

from engine.cad.layer_export import DEFAULT_LAYERS, filtered_drawing, filtered_package, layer_catalog


def test_only_selected_layers_are_written_and_geodata_is_retained(tmp_path):
    dxf_path = tmp_path / "da_drafting.dxf"
    drawing = ezdxf.new("R2018", units=21)
    drawing.header["$LATITUDE"] = 42.43
    drawing.header["$LONGITUDE"] = -87.91
    model = drawing.modelspace()
    model.new_geodata()
    layers = ("PLAT_ROW", "PLAT_BOC", "PLAT_EOC", "ROAD_CENTERLINES", "GEO_BASE_POINT")
    for index, layer in enumerate(layers):
        drawing.layers.new(layer)
        model.add_line((100, index + 100), (200, index + 100), dxfattribs={"layer": layer})
    drawing.saveas(dxf_path)
    metadata = {"drawing": {"metres_per_unit": 1200 / 3937}, "validation": {"original": True},
                "dxf_sha256": sha256(dxf_path.read_bytes()).hexdigest()}
    (tmp_path / "cad_georeference.json").write_text(json.dumps(metadata), encoding="utf-8")
    with ZipFile(tmp_path / "cad_autocad.zip", "w") as package:
        package.writestr("cad_base_point.kml", "base point")
        package.writestr("AutoCAD Geolocation.txt", "setup")
    data, report = filtered_drawing(tmp_path, {"plat_row_edges", "plat_boc_edges", "plat_eoc_edges"})
    exported = ezdxf.read(StringIO(data.decode("utf-8")))
    assert {item.dxf.layer for item in exported.modelspace()} == set(layers[:3])
    assert exported.modelspace().get_geodata() is not None
    assert exported.units == 21
    assert exported.header["$LATITUDE"] == 42.43
    assert exported.header["$LONGITUDE"] == -87.91
    assert not exported.audit().has_errors
    with ZipFile(BytesIO(filtered_package(tmp_path, data, report))) as package:
        assert package.read("da_drafting.dxf") == data
        assert json.loads(package.read("cad_georeference.json"))["dxf_sha256"] == sha256(data).hexdigest()
    assert sha256(dxf_path.read_bytes()).hexdigest() == metadata["dxf_sha256"]
    assert next(item for item in layer_catalog(exported) if item["id"] == "road_centerlines")["count"] == 0
    assert {item["id"] for item in layer_catalog(exported) if item["default"]} == DEFAULT_LAYERS
    with pytest.raises(ValueError):
        filtered_drawing(tmp_path, {"draft_notes"})



def test_individual_selection_removes_only_the_matching_extra_line(tmp_path):
    from pyproj import Transformer

    projection = Transformer.from_pipeline("+proj=noop")
    drawing = ezdxf.new("R2018", units=6)
    model = drawing.modelspace()
    paths = [[(1, 2), (2, 2)], [(1, 3), (2, 3)]]
    for points in paths:
        model.add_lwpolyline(points, dxfattribs={"layer": "ROAD_CENTERLINES"})
    model.add_lwpolyline([(1, 4), (2, 4)], dxfattribs={"layer": "PLAT_ROW"})
    drawing.saveas(tmp_path / "da_drafting.dxf")
    (tmp_path / "road_centerlines.geojson").write_text(json.dumps({
        "type": "FeatureCollection",
        "features": [{"type": "Feature", "properties": {},
                      "geometry": {"type": "LineString", "coordinates": points}} for points in paths],
    }), encoding="utf-8")
    (tmp_path / "cad_georeference.json").write_text(json.dumps({
        "drawing": {"metres_per_unit": 1, "grid_to_drawing_scale": 1, "offset_xy": [0, 0]},
        "transformation": {"pipeline": projection.definition},
    }), encoding="utf-8")
    keys = {"road_centerlines", "plat_row_edges"}
    data, report = filtered_drawing(tmp_path, keys, excluded_lines=["road_centerlines:0"])
    exported = ezdxf.read(StringIO(data.decode("utf-8")))
    centers = list(exported.modelspace().query('LWPOLYLINE[layer=="ROAD_CENTERLINES"]'))
    assert len(centers) == 1
    assert centers[0].get_points("xy") == [(1, 3), (2, 3)]
    assert len(exported.modelspace().query('LWPOLYLINE[layer=="PLAT_ROW"]')) == 1
    assert report["excluded_entity_count"] == 1
    with pytest.raises(ValueError, match="invalid"):
        filtered_drawing(tmp_path, keys, excluded_lines=["plat_row_edges:0"])
