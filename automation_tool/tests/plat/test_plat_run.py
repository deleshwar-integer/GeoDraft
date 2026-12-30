"""Verify the combined extraction consumes uploaded widths on either road source."""
from io import StringIO
import json
import sys

import ezdxf
import geopandas as gpd
import pytest
from shapely.geometry import LineString, Point, box, mapping

from engine.pipeline import cli
from engine.cad.layer_export import filtered_drawing
from engine.plat.run import extract_plat_input


@pytest.mark.parametrize("source", ["osm", "overture"])
def test_plat_source_is_exported_through_the_combined_run(monkeypatch, tmp_path, source):
    selected = "f" * 32
    folder = tmp_path / selected
    folder.mkdir()
    field = {"unit": "ft", "observations": [
        {"fid": 1, "road": "Example Lane", "lon_lat": [-87.99995, 42.0002],
         "row_width": 40, "boc_width": 22, "eoc_width": 20},
        {"fid": 2, "road": "Example Lane", "lon_lat": [-88, 42.0005],
         "row_width": 65, "boc_width": 23, "eoc_width": 21},
    ]}
    (folder / "field_observations.json").write_text(json.dumps(field), encoding="utf-8")
    plat = extract_plat_input(tmp_path, {"run_id": selected, "field_ids": [1]})
    options = tmp_path / "options.json"
    options.write_text(json.dumps({"plat_inputs": plat}), encoding="utf-8")
    boundary = tmp_path / "boundary.geojson"
    boundary.write_text(json.dumps({"type": "Feature", "properties": {"cad_base_point": [-88, 42.0002]},
                                    "geometry": mapping(box(-88.001, 41.9998, -87.999, 42.0012))}), encoding="utf-8")
    props = {"name": ["Example Lane"], "highway": ["residential"]}
    if source == "overture":
        props.update(source=["Overture Maps"], source_id=["example"])
    else:
        props.update(osm_type=["way"], osm_id=[301])
    roads = gpd.GeoDataFrame(props, geometry=[LineString([(-88, 42), (-88, 42.001)])], crs=4326)
    buildings = gpd.GeoDataFrame(geometry=[], crs=4326)

    def osm(_area, _mode, _temporary, report, *, prefer_plat_xml=False):
        assert prefer_plat_xml
        report.update(network_status="unavailable", retrieval_method="fixture")
        return roads, buildings, None

    monkeypatch.setattr(cli, "fetch_areas", osm)
    monkeypatch.setattr(cli, "fetch_overture_drafting", lambda _: (roads, buildings, "fixture"))
    output = tmp_path / "extracted"
    monkeypatch.setattr(sys, "argv", ["main.py", "--boundary", str(boundary), "--output", str(output),
                                       "--source", source, "--engineering-options", str(options),
                                       "--target-crs", "EPSG:32616", "--drawing-unit", "metre"])
    assert cli.main() == 0
    report = json.loads((output / "report.json").read_text())
    assert report["plat_layers"]["field_points_selected"] == 1
    assert {kind: value["segments"] for kind, value in report["plat_layers"]["layers"].items()} == {
        "ROW": 2, "BOC": 2, "EOC": 2}
    cad = ezdxf.readfile(output / "da_drafting.dxf")
    preview = (output / "preview.html").read_text(encoding="utf-8")
    assert "Plat width dimensions" in preview
    for kind in ("ROW", "BOC", "EOC"):
        polylines = cad.modelspace().query(f'LWPOLYLINE[layer=="PLAT_{kind}"]')
        assert len(polylines) == 2
        inline_name = 'EOP' if kind == 'EOC' else kind
        assert cad.layers.get(f'PLAT_{kind}').dxf.linetype == f'{inline_name}_INLINE'
        pattern = cad.linetypes.get(f'{inline_name}_INLINE')
        assert pattern.pattern_tags.tags.get_first_value(9) == inline_name
        assert all(edge.dxf.flags & 128 for edge in polylines)
        assert min(max(p[1] for p in edge.get_points("xy")) - min(p[1] for p in edge.get_points("xy"))
                   for edge in polylines) > 100
        assert f"{kind} from plat survey" in preview
        assert report["plat_layers"]["layers"][kind]["width_dimensions"] == 1
    dims = cad.modelspace().query('DIMENSION[layer=="PLAT_WIDTH_DIMENSIONS"]')
    assert len(dims) == 3
    assert {entity.dxf.text.split()[0] for entity in dims} == {"ROW", "BOC", "EOC"}
    assert sorted(entity.get_measurement() for entity in dims) == pytest.approx([6.096, 6.7056, 12.192], abs=.02)
    midpoint, = cad.modelspace().query('POINT[layer=="PLAT_BOC_MIDPOINTS"]')
    center = midpoint.dxf.location.vec2
    for dimension in dims:
        for endpoint in (dimension.dxf.defpoint2.vec2, dimension.dxf.defpoint3.vec2):
            assert endpoint.distance(center) == pytest.approx(dimension.get_measurement() / 2, abs=.01)
    assert not cad.modelspace().query('LWPOLYLINE[layer=="ROAD_CENTERLINES"]')
    assert "Engineering centerlines" not in preview
    assert "BOC midpoint references" in preview
    boc_centerline, = cad.modelspace().query('LWPOLYLINE[layer=="PLAT_BOC_CENTERLINES"]')
    assert LineString(boc_centerline.get_points("xy")).distance(Point(center)) < .01
    assert len(cad.modelspace().query('ARC[layer=="PLAT_BOC_ARCS"]')) == 2
    assert len(cad.modelspace().query('POINT[layer=="PLAT_BOC_ARC_ENDPOINTS"]')) == 4
    payload, _ = filtered_drawing(
        output, {"plat_boc_centerlines", "plat_corner_arcs", "plat_arc_endpoints"},
        excluded_lines=["plat_corner_arcs:0"],
    )
    filtered = ezdxf.read(StringIO(payload.decode("utf-8")))
    assert len(filtered.modelspace().query("ARC")) == 1
    assert len(filtered.modelspace().query("POINT")) == 2
    assert not filtered.audit().has_errors
    assert len(cad.modelspace().query('POINT[layer=="PLAT_FIELD_POINTS"]')) == 1

