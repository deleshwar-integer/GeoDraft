"""Export a saved run with road lines edited by hand in the workbench."""
from io import BytesIO, StringIO
import json
from zipfile import ZipFile

import ezdxf
import geopandas as gpd
import pytest
from shapely.geometry import LineString, box

from engine.boundary.core import BoundaryError, load_boundary
from engine.cad.crs import select_cad_crs
from engine.cad.drafting import CAD_LAYERS, PARCEL_NUMBER_M, PARCEL_NUMBER_MIN_M, save_cad_export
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
    }, all_layers=True)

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
    dxf, _, summary = build_manual_draft(run_folder, {"observed_road_edges": collection(ORIGINAL_EDGE)}, all_layers=True)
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

    dxf, _, summary = build_manual_draft(run_folder, {name: collection(edited)}, all_layers=True)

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


def save_survey(folder, *edges):
    """Parcels, the survey edges with their measurements, and geometry the engine generated around them."""
    def save(name, *features):
        (folder / f"{name}.geojson").write_text(json.dumps({"type": "FeatureCollection", "features": list(features)}), encoding="utf-8")

    def feature(geometry_type, coordinates, **properties):
        return {"type": "Feature", "properties": properties, "geometry": {"type": geometry_type, "coordinates": coordinates}}

    # One parcel reaches across the west side of the DA.
    save("parcel_source", feature("Polygon", [[[-87.652, 41.884], [-87.648, 41.884], [-87.648, 41.886], [-87.652, 41.886], [-87.652, 41.884]]],
                                  source="County GIS"))
    save("parcels", feature("LineString", [[-87.65, 41.884], [-87.648, 41.884]], source="County GIS"))
    across = [[-87.647, 41.8829], [-87.647, 41.8831]]
    save("plat_width_dimensions", *(feature("LineString", across, edge_type=edge, width_m=22.2) for edge in edges))
    for edge in edges:
        save(f"plat_{edge.lower()}_edges", *collection(ORIGINAL_EDGE)["features"])
    arc = [[-87.648, 41.882], [-87.6479, 41.88205], [-87.6478, 41.8822]]
    save("plat_corner_arcs", feature("LineString", arc, arc_id=0, kind="Corner", radius_m=9.0, points=arc))
    save("plat_arc_endpoints", feature("Point", arc[0], arc_id=0), feature("Point", arc[-1], arc_id=0))
    save("plat_boc_midpoints", feature("Point", [-87.647, 41.883]))
    save("plat_boc_centerlines", *collection(ORIGINAL_EDGE)["features"])


def test_export_holds_only_parcels_boundary_and_measured_road_edges(run_folder):
    save_survey(run_folder, "ROW", "BOC", "EOC")
    manual = [(-87.649, 41.885), (-87.644, 41.886)]
    size = [[-87.647, 41.885], [-87.646, 41.885]]

    dxf, package, summary = build_manual_draft(
        run_folder, {"observed_road_edges": collection(manual, source="manual")},
        [{"id": "dimension:1", "layer": "drafted_dimensions", "points": size, "properties": {}}])

    drawing = read_dxf(dxf)
    model = drawing.modelspace()
    kept = {"PARCEL_BOUNDARIES", "DA_BOUNDARY", "PLAT_ROW", "PLAT_BOC", "PLAT_EOC", "PLAT_WIDTH_DIMENSIONS",
            "OBSERVED_ROAD_EDGES", "DRAFT_DIMENSIONS"}
    assert {entity.dxf.layer for entity in model} == kept
    assert {layer.dxf.name for layer in drawing.layers} == kept | {"0", "Defpoints"}
    assert not model.query("ARC")
    assert [entity.dxf.text.split()[0] for entity in model.query('DIMENSION[layer=="PLAT_WIDTH_DIMENSIONS"]')] == ["ROW", "BOC", "EOC"]
    assert model.get_geodata() is not None and not drawing.audit().has_errors
    west = min(x for x, _ in lines_on(drawing, "DA_BOUNDARY")[0])
    parcels = lines_on(drawing, "PARCEL_BOUNDARIES")
    assert parcels and min(x for line in parcels for x, _ in line) > west - 0.01
    assert {"plat_corner_arcs", "plat_arc_endpoints", "road_left_edges", "road_surfaces"} <= set(summary["omitted_layers"])
    with ZipFile(BytesIO(package)) as archive:
        assert archive.read("da_drafting.dxf") == dxf
        assert {"cad_georeference.json", "cad_base_point.kml", "AutoCAD Geolocation.txt", "manual_draft.json"} <= set(archive.namelist())


def test_house_numbers_are_readable_and_stay_inside_their_parcel(run_folder):
    def lot(number, west, east):
        ring = [[west, 41.884], [east, 41.884], [east, 41.886], [west, 41.886], [west, 41.884]]
        return {"type": "Feature", "properties": {"source": "County GIS", "parcel_number": "0325300001", "house_number": number},
                "geometry": {"type": "Polygon", "coordinates": [ring]}}

    # About 83 m and 12 m wide, and one without an address.
    lots = {"type": "FeatureCollection", "features": [lot("14120", -87.648, -87.647), lot("39240", -87.647, -87.64685), lot("", -87.64685, -87.645)]}
    for name in ("parcels", "parcel_source"):
        (run_folder / f"{name}.geojson").write_text(json.dumps(lots), encoding="utf-8")

    dxf, _, _ = build_manual_draft(run_folder, {"observed_road_edges": collection()})

    drawing = read_dxf(dxf)
    labels = {entity.dxf.text: entity for entity in drawing.modelspace().query('TEXT[layer=="PARCEL_ADDRESS_LABELS"]')}
    assert set(labels) == {"14120", "39240"}
    assert labels["14120"].dxf.height == PARCEL_NUMBER_M
    assert PARCEL_NUMBER_MIN_M < labels["39240"].dxf.height < PARCEL_NUMBER_M
    edges = [LineString(points) for points in lines_on(drawing, "PARCEL_BOUNDARIES")]
    for number, label in labels.items():
        centre, half = label.dxf.align_point, label.dxf.height / 2
        text = box(centre.x - half * len(number), centre.y - half, centre.x + half * len(number), centre.y + half)
        assert not any(edge.intersects(text) for edge in edges)


def test_export_goes_without_parcels_and_edge_of_pavement_a_run_does_not_have(run_folder):
    save_survey(run_folder, "ROW", "BOC")
    for name in ("parcels", "parcel_source"):
        (run_folder / f"{name}.geojson").write_text(json.dumps(collection()), encoding="utf-8")
    dxf, _, _ = build_manual_draft(run_folder, {"observed_road_edges": collection()})
    assert {entity.dxf.layer for entity in read_dxf(dxf).modelspace()} == {"DA_BOUNDARY", "PLAT_ROW", "PLAT_BOC", "PLAT_WIDTH_DIMENSIONS"}


def test_all_layers_adds_the_generated_geometry_to_the_parcels(run_folder):
    save_survey(run_folder, "ROW", "BOC")
    dxf, _, _ = build_manual_draft(run_folder, {"observed_road_edges": collection()}, all_layers=True)
    drawing = read_dxf(dxf)
    assert len(drawing.modelspace().query('ARC[layer=="PLAT_BOC_ARCS"]')) == 1
    assert lines_on(drawing, "PARCEL_BOUNDARIES") and lines_on(drawing, "ROAD_LEFT_EDGES")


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
