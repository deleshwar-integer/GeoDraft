"""Export a saved run with road lines edited by hand in the workbench."""
from io import BytesIO, StringIO
import json
from zipfile import ZipFile

import ezdxf
import geopandas as gpd
import pytest
from shapely.geometry import LineString

from engine.boundary.core import BoundaryError, load_boundary
from engine.cad.crs import select_cad_crs
from engine.cad.drafting import CAD_LAYERS, save_cad_export
from engine.cad.manual_draft import build_manual_draft

BOUNDARY = {
    "type": "FeatureCollection",
    "features": [{
        "type": "Feature", "properties": {},
        "geometry": {"type": "Polygon", "coordinates": [[
            [-87.65, 41.88], [-87.64, 41.88], [-87.64, 41.89], [-87.65, 41.89], [-87.65, 41.88],
        ]]},
    }],
}
ORIGINAL_EDGE = [(-87.648, 41.882), (-87.646, 41.884)]


def collection(*lines, **properties):
    return {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": properties,
         "geometry": {"type": "LineString", "coordinates": [list(point) for point in line]}}
        for line in lines
    ]}


@pytest.fixture
def run_folder(tmp_path):
    """A saved run: boundary, CAD settings, one original left edge and one derived surface."""
    (tmp_path / "boundary.geojson").write_text(json.dumps(BOUNDARY), encoding="utf-8")
    boundary = load_boundary(tmp_path / "boundary.geojson")
    projection = select_cad_crs(boundary, {"target_crs": "EPSG:32616", "drawing_unit": "metre"})
    layers = {name: gpd.GeoDataFrame(geometry=[], crs=4326) for name in CAD_LAYERS}
    layers["boundary"] = boundary
    layers["road_left_edges"] = gpd.GeoDataFrame(geometry=[LineString(ORIGINAL_EDGE)], crs=4326)
    save_cad_export(tmp_path, layers, projection)
    (tmp_path / "road_left_edges.geojson").write_text(
        json.dumps(collection(ORIGINAL_EDGE)), encoding="utf-8")
    (tmp_path / "road_surfaces.geojson").write_text(json.dumps({
        "type": "FeatureCollection", "features": [{
            "type": "Feature", "properties": {}, "geometry": {"type": "Polygon", "coordinates": [[
                [-87.648, 41.882], [-87.647, 41.882], [-87.647, 41.883], [-87.648, 41.882]]]},
        }]}), encoding="utf-8")
    return tmp_path


def read_dxf(payload):
    # The saved file uses Windows line endings, so translate them as a text file read would.
    return ezdxf.read(StringIO(payload.decode("utf-8"), newline=None))


def lines_on(drawing, layer):
    return [entity.get_points("xy") for entity in drawing.modelspace().query(f'LWPOLYLINE[layer=="{layer}"]')]


def test_edited_and_manual_lines_replace_the_original_edges(run_folder):
    edited = [(-87.648, 41.882), (-87.647, 41.8835), (-87.646, 41.884)]
    manual = [(-87.649, 41.885), (-87.644, 41.886)]
    before = (run_folder / "da_drafting.dxf").read_bytes()

    dxf, package, summary = build_manual_draft(run_folder, {
        "road_left_edges": collection(edited),
        "observed_road_edges": collection(manual, source="manual"),
    })

    drawing = read_dxf(dxf)
    assert len(lines_on(drawing, "ROAD_LEFT_EDGES")) == 1
    assert len(lines_on(drawing, "ROAD_LEFT_EDGES")[0]) == 3
    assert len(lines_on(drawing, "OBSERVED_ROAD_EDGES")) == 1
    assert not lines_on(drawing, "ROAD_SURFACES")
    assert drawing.units == 6
    assert summary["edited_layers"] == {"observed_road_edges": 1, "road_left_edges": 1}
    assert summary["omitted_layers"] == ["road_surfaces"]
    with ZipFile(BytesIO(package)) as archive:
        assert {"da_drafting.dxf", "cad_georeference.json", "cad_base_point.kml",
                "AutoCAD Geolocation.txt", "manual_draft.json"} <= set(archive.namelist())
        assert json.loads(archive.read("manual_draft.json"))["omitted_layers"] == ["road_surfaces"]
    assert (run_folder / "da_drafting.dxf").read_bytes() == before


def test_unedited_line_layers_come_from_the_saved_run(run_folder):
    dxf, _, summary = build_manual_draft(run_folder, {"observed_road_edges": collection(ORIGINAL_EDGE)})
    drawing = read_dxf(dxf)
    assert len(lines_on(drawing, "ROAD_LEFT_EDGES")) == 1
    assert summary["edited_layers"] == {"observed_road_edges": 1}


@pytest.mark.parametrize("name,cad_layer", [
    ("plat_boc_edges", "PLAT_BOC"),
    ("plat_row_edges", "PLAT_ROW"),
    ("plat_eoc_edges", "PLAT_EOC"),
    ("plat_boc_centerlines", "PLAT_BOC_CENTERLINES"),
])
def test_edited_plat_line_replaces_saved_geometry(run_folder, name, cad_layer):
    (run_folder / f"{name}.geojson").write_text(json.dumps(collection(ORIGINAL_EDGE)), encoding="utf-8")
    edited = [ORIGINAL_EDGE[0], (-87.647, 41.8835), ORIGINAL_EDGE[1]]

    dxf, _, summary = build_manual_draft(run_folder, {name: collection(edited)})

    assert [len(points) for points in lines_on(read_dxf(dxf), cad_layer)] == [3]
    assert summary["edited_layers"] == {name: 1}


def test_corner_fit_export_keeps_native_arc_segment(run_folder):
    arc = [[-87.648, 41.882], [-87.6479, 41.88205], [-87.6478, 41.8822]]
    path = [[-87.649, 41.882], *arc, [-87.6478, 41.883]]
    dxf, _, _ = build_manual_draft(run_folder, {
        "plat_boc_edges": collection(path, corner_fit_arcs=[arc]),
    })

    drawing = read_dxf(dxf)
    polyline = drawing.modelspace().query('LWPOLYLINE[layer=="PLAT_BOC"]').first
    assert polyline.has_arc
    assert len(polyline) == 4
    assert polyline.get_points("b")[1][0] > 0

@pytest.mark.parametrize("layers, code", [
    (None, "invalid_draft"),
    ({}, "invalid_draft"),
    ({"road_surfaces": collection(ORIGINAL_EDGE)}, "invalid_draft"),
    ({"road_left_edges": {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {}, "geometry": {"type": "Point", "coordinates": [0, 0]}}]}},
     "invalid_draft"),
    ({"road_left_edges": collection([(-87.648, 41.882)])}, "invalid_draft"),
    ({"road_left_edges": collection([(-87.648, 41.882), (500, 41.884)])}, "invalid_draft"),
])
def test_invalid_drafts_are_rejected(run_folder, layers, code):
    with pytest.raises(BoundaryError) as error:
        build_manual_draft(run_folder, layers)
    assert error.value.code == code


def test_unknown_run_is_not_found(tmp_path):
    with pytest.raises(BoundaryError) as error:
        build_manual_draft(tmp_path, {"road_left_edges": collection(ORIGINAL_EDGE)})
    assert error.value.http_status == 404


def test_cul_de_sac_exports_four_tangent_native_arcs(run_folder):
    from math import atan2, cos, sin, pi, sqrt
    from pyproj import Transformer

    # Same analytic construction as the editor: R=15m, half-road=5m, entry=4.572m.
    radius, entry, half = 15.0, 4.572, 5.0
    setback = sqrt((radius + entry)**2 - (half + entry)**2)
    upper_center = (-setback, half + entry)
    upper_contact = tuple(v * radius / (radius + entry) for v in upper_center)
    angle = atan2(upper_contact[1], upper_contact[0])
    project = Transformer.from_crs(32616, 4326, always_xy=True)
    origin = Transformer.from_crs(4326, 32616, always_xy=True).transform(-87.646, 41.884)

    def arc(center, r, start, sweep):
        return [list(project.transform(
            origin[0] + center[0] + r*cos(start+sweep*i/40),
            origin[1] + center[1] + r*sin(start+sweep*i/40),
        )) for i in range(41)]

    first = arc(upper_center, entry, -pi/2, angle-pi+pi/2)
    bulb_a = arc((0, 0), radius, angle, -angle)
    bulb_b = arc((0, 0), radius, 0, -angle)
    last = arc((-setback, -half-entry), entry, pi-angle, angle-pi/2)
    arcs = [first, bulb_a, bulb_b, last]
    # Share identical endpoints as the editor does; independent sin/cos evaluations can differ.
    for previous, following in zip(arcs, arcs[1:]):
        following[0] = previous[-1]
    path = [*first, *bulb_a[1:], *bulb_b[1:], *last[1:]]
    dxf, _, _ = build_manual_draft(run_folder, {
        "plat_boc_edges": collection(path, source="manual_cul_de_sac", corner_fit_arcs=arcs),
    })
    drawing = read_dxf(dxf)
    polyline = drawing.modelspace().query('LWPOLYLINE[layer=="PLAT_BOC"]').first
    assert len(polyline) == 5
    bulges = [point[0] for point in polyline.get_points("b")]
    assert bulges[0] > 0 and bulges[1] < 0 and bulges[2] < 0 and bulges[3] > 0
    assert len(list(polyline.virtual_entities())) == 4
