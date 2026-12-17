"""The HTTP side: context, analysis, references, batch, feedback and the DXF round trip on a small saved run."""
import base64
import json
from threading import Thread
import time

import geopandas as gpd
import numpy as np
import pytest
import requests
from shapely.geometry import LineString, Point, Polygon

from app import config
from app.routes import smart_drafting
from app.server import Server
from engine.boundary.core import load_boundary
from engine.cad.crs import select_cad_crs
from engine.cad.drafting import CAD_LAYERS, save_cad_export
from engine.smart_drafting.edits import sample_arc
from engine.smart_drafting.frame import WorkFrame

RUN = "a" * 32
AREA = [[-87.65, 41.88], [-87.64, 41.88], [-87.64, 41.89], [-87.65, 41.89], [-87.65, 41.88]]
HOUSE = [[-87.646, 41.884], [-87.6458, 41.884], [-87.6458, 41.8842], [-87.646, 41.8842], [-87.646, 41.884]]


def feature(kind, coordinates, **properties):
    return {"type": "Feature", "properties": properties, "geometry": {"type": kind, "coordinates": coordinates}}


def collection(*features):
    return {"type": "FeatureCollection", "features": list(features)}


@pytest.fixture
def service(tmp_path, monkeypatch):
    """A running server over a saved run with one survey road."""
    folder = tmp_path / "web_runs" / RUN
    folder.mkdir(parents=True)
    files = {
        "boundary": collection(feature("Polygon", [AREA])),
        "plat_boc_edges": collection(feature("LineString", [[-87.648, 41.88403], [-87.644, 41.88403]], road="Elm Street", side="left"),
                                     feature("LineString", [[-87.648, 41.88397], [-87.644, 41.88397]], road="Elm Street", side="right")),
        "plat_boc_centerlines": collection(feature("LineString", [[-87.648, 41.884], [-87.644, 41.884]], road="Elm Street")),
        "plat_width_dimensions": collection(feature("LineString", [[-87.646, 41.88397], [-87.646, 41.88403]], road="elm street", edge_type="BOC", fid=4, width_m=6.664)),
        "engineering_buildings": collection(feature("Polygon", [HOUSE], building_id="b1")),
    }
    for name, document in files.items():
        (folder / f"{name}.geojson").write_text(json.dumps(document), encoding="utf-8")
    boundary = load_boundary(folder / "boundary.geojson")
    projection = select_cad_crs(boundary, {"target_crs": "EPSG:32616", "drawing_unit": "US survey foot"})
    layers = {name: gpd.GeoDataFrame(geometry=[], crs=4326) for name in CAD_LAYERS}
    save_cad_export(folder, {**layers, "boundary": boundary}, projection)
    monkeypatch.setattr(config, "RUNS", tmp_path / "web_runs")
    monkeypatch.setattr(smart_drafting, "contexts", smart_drafting.ContextCache())
    monkeypatch.setattr(smart_drafting, "batches", smart_drafting.Batches())
    server = Server(("127.0.0.1", 0))
    Thread(target=server.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{server.server_address[1]}"

    def call(path, body=None):
        reply = requests.get(base + path, timeout=30) if body is None else requests.post(base + path, json=body, timeout=60)
        return reply.status_code, reply.json() if "json" in reply.headers["Content-Type"] else reply.content

    call.folder, call.root = folder, tmp_path
    yield call
    server.shutdown()
    server.server_close()


def test_context_describes_coordinates_widths_and_limits(service):
    status, context = service(f"/api/runs/{RUN}/drafting/context")
    assert status == 200
    assert context["drawing"]["unit"] == "US survey foot" and context["drawing"]["max_error_m"] < 0.0005
    assert context["verified_widths"] == [{"key": "elm street", "kind": "BOC", "width_m": 6.664, "at": pytest.approx([-87.646, 41.884]), "source": "Field survey, point 4"}]
    assert context["limits"]["endpoint_gap_m"] == [0.001, 5.0] and context["settings"]["max_displacement_m"] == 1.524
    assert context["sources"] == []


def test_analysis_answers_for_the_submitted_lines_and_changes_no_file(service):
    before = {path.name: path.read_bytes() for path in service.folder.iterdir()}
    lines = [{"id": "x", "layer": "plat_boc_edges", "points": [[-87.648, 41.88403], [-87.646, 41.88403]], "properties": {"road": "Elm Street"}},
             {"id": "y", "layer": "plat_boc_edges", "points": [[-87.645995, 41.88403], [-87.644, 41.88403]], "properties": {"road": "Elm Street"}}]
    status, result = service(f"/api/runs/{RUN}/drafting/analyze", {"revision": 7, "lines": lines})
    assert status == 200 and result["revision"] == 7
    assert [item["type"] for item in result["conditions"]] == ["disconnected_endpoint"]
    assert service(f"/api/runs/{RUN}/drafting/analyze", {"lines": lines, "area": [-87.65, 41.88, -87.649, 41.881]})[1]["conditions"] == []
    assert service(f"/api/runs/{RUN}/drafting/analyze", {"lines": lines, "types": ["overshoot"]})[1]["conditions"] == []
    assert {path.name: path.read_bytes() for path in service.folder.iterdir()} == before


@pytest.mark.parametrize("path, body, status", [
    (f"/api/runs/{'b' * 32}/drafting/context", None, 404),
    (f"/api/runs/{RUN}/drafting/analyze", {"lines": "x"}, 400),
    (f"/api/runs/{RUN}/drafting/analyze", {"lines": [], "types": ["nonsense"]}, 400),
    (f"/api/runs/{RUN}/drafting/analyze", {"lines": [], "settings": {"overshoot_m": 99}}, 400),
    (f"/api/runs/{RUN}/drafting/unknown", {"lines": []}, 404),
    ("/api/drafting/batch", {"runs": ["../secret"]}, 400),
    (f"/api/drafting/batch/{'c' * 32}", None, 404),
])
def test_bad_requests_are_refused(service, path, body, status):
    assert service(path, body)[0] == status


def test_switch_turns_everything_off(service, monkeypatch):
    monkeypatch.setenv("GEODRAFT_SMART_DRAFTING", "off")
    assert service(f"/api/runs/{RUN}/drafting/context")[0] == 404


def test_reference_needs_permission_a_place_and_a_coordinate_system(service, tmp_path):
    url = f"/api/runs/{RUN}/drafting/references"
    points = {"name": "Checkpoints", "kind": "survey", "accuracy_m": 0.03, "format": "points", "data": [{"lat": 41.884, "lng": -87.646, "label": "CP 1"}]}
    assert service(url, points)[1]["code"] == "reference_not_approved"
    assert service(url, {**points, "approved": True, "data": [{"lat": 10.0, "lng": 10.0}]})[1]["code"] == "reference_outside_area"
    status, added = service(url, {**points, "approved": True})
    assert status == 200 and added["quality"]["grade"] == "verified" and added["points"][0]["label"] == "CP 1"
    assert service(url, {**points, "approved": True, "name": "No accuracy", "accuracy_m": None})[1]["quality"]["grade"] == "weak"

    bare = tmp_path / "bare.gpkg"
    gpd.GeoDataFrame(geometry=[LineString([(0, 0), (1, 1)])]).to_file(bare, driver="GPKG")
    packed = {"name": "GPKG", "kind": "reference", "accuracy_m": 0.2, "format": "gpkg", "approved": True, "data": base64.b64encode(bare.read_bytes()).decode()}
    assert service(url, packed)[1]["code"] == "invalid_reference"
    placed = tmp_path / "placed.gpkg"
    gpd.GeoDataFrame(geometry=[LineString([(-87.648, 41.88403), (-87.644, 41.88403)])], crs=4326).to_crs(32616).to_file(placed, driver="GPKG")
    status, added = service(url, {**packed, "data": base64.b64encode(placed.read_bytes()).decode()})
    assert status == 200 and added["quality"]["grade"] == "usable"
    assert added["lines"][0]["points"][0] == pytest.approx([-87.648, 41.88403], abs=1e-9)

    names = [source["name"] for source in service(f"/api/runs/{RUN}/drafting/context")[1]["sources"]]
    assert names == ["Checkpoints", "No accuracy", "GPKG"]
    assert service(url + "/remove", {"id": added["id"]})[0] == 200
    assert len(service(f"/api/runs/{RUN}/drafting/context")[1]["sources"]) == 2


def test_reference_coordinates_can_be_typed_in_drawing_units(service):
    projection = select_cad_crs(load_boundary(service.folder / "boundary.geojson"), {"target_crs": "EPSG:32616", "drawing_unit": "US survey foot"})
    x, y = projection.drawing_xy(-87.646, 41.884)
    _, added = service(f"/api/runs/{RUN}/drafting/references", {"name": "XY", "kind": "survey", "accuracy_m": 0.03, "format": "points", "approved": True, "data": [{"x": float(x), "y": float(y)}]})
    assert added["points"][0]["at"] == pytest.approx([-87.646, 41.884], abs=1e-9)


def test_batch_reports_and_writes_nothing(service):
    before = sorted(path.name for path in service.folder.iterdir())
    status, batch = service("/api/drafting/batch", {"runs": [RUN, "b" * 32]})
    assert status == 202
    for _ in range(100):
        batch = service(f"/api/drafting/batch/{batch['id']}")[1]
        if batch["status"] != "running":
            break
        time.sleep(0.1)
    assert batch["status"] == "finished" and batch["done"] == 2
    good, missing = batch["runs"]
    assert good["error"] is None and good["summary"]["lines"] == 5 and missing["error"] == "Drafting run not found."
    report = service(f"/api/drafting/batch/{batch['id']}/report.csv")[1]
    assert report.startswith(b"\xef\xbb\xbfrun,severity,condition")
    assert sorted(path.name for path in service.folder.iterdir()) == before


def test_feedback_is_kept_and_summed_up_without_changing_limits(service):
    url = f"/api/runs/{RUN}/drafting/feedback"
    entry = {"decision": "accepted", "condition": "near_miss", "strategy": "vertex_to_segment", "metrics": {"max_displacement_m": 0.4}, "line_ids": ["a"], "operation": "op-1"}
    assert service(url, entry)[0] == 200 and service(url, {**entry, "decision": "rejected", "note": "Driveway"})[0] == 200
    assert service(url, {**entry, "decision": "maybe"})[0] == 400
    _, feedback = service(url)
    assert feedback["total"] == 2
    assert feedback["summary"] == [{"condition": "near_miss", "strategy": "vertex_to_segment", "accepted": 1, "rejected": 1, "adjusted": 0, "total": 2, "acceptance": 0.5,
                                    "largest_accepted_m": 0.4, "enough_to_review": False}]
    assert service(f"/api/runs/{RUN}/drafting/context")[1]["settings"]["endpoint_gap_m"] == 0.9


def test_dxf_round_trip_keeps_lines_arcs_outlines_and_dimensions(service):
    frame = WorkFrame((-87.646, 41.884))
    arc = sample_arc((30, 10), 10, -np.pi / 2, np.pi / 2)
    curb = frame.to_lonlat([(0, 0), *arc, (40, 60)]).tolist()
    # A closed building with one rounded corner: four sides, and an arc that ends on the first vertex.
    corner = sample_arc((5, 5), 5, np.pi, np.pi / 2)
    house = frame.to_lonlat([(5, 0), (20, 0), (20, 15), (0, 15), *corner]).tolist()
    house[-1] = house[0]
    spans = [house[-len(corner):]]
    size = frame.to_lonlat([(0, 0), (0, 3), (12, 3), (12, 0)]).tolist()
    body = {"layers": {"plat_boc_edges": collection(feature("LineString", curb, road="Elm Street", corner_fit_arcs=[curb[1:-1]]))},
            "drafting": [{"id": "engineering_buildings:1", "layer": "engineering_buildings", "points": house, "properties": {"corner_fit_arcs": spans}},
                         {"id": "d1", "layer": "drafted_dimensions", "points": size, "properties": {}}],
            "all_layers": True}
    status, report = service(f"/api/runs/{RUN}/drafting/verify-dxf", body)
    assert status == 200 and report["problems"] == [] and report["passed"]
    assert report["lines"] == report["matched"] == 2 and report["arcs_found"] == report["arcs_expected"] == 2
    assert report["max_difference_m"] < 3e-4 and report["dimensions"] == 1 and report["unit"] == "US survey foot"
    # The standard export has no buildings, so the check names the layer instead of calling the outline lost.
    status, report = service(f"/api/runs/{RUN}/drafting/verify-dxf", {**body, "all_layers": False})
    assert status == 200 and report["passed"] and report["lines"] == report["matched"] == 1
    assert report["skipped_layers"] == ["engineering_buildings"]


def test_exported_dimension_measures_the_drawn_distance(service):
    import ezdxf
    from io import StringIO
    frame = WorkFrame((-87.646, 41.884))
    size = frame.to_lonlat([(0, 0), (0, 3), (12, 3), (12, 0)]).tolist()
    _, dxf = service(f"/api/runs/{RUN}/manual-draft", {"format": "dxf", "layers": {"observed_road_edges": collection()},
                                                       "drafting": [{"id": "d1", "layer": "drafted_dimensions", "points": size, "properties": {}}]})
    drawing = ezdxf.read(StringIO(dxf.decode(), newline=None))
    dimension = drawing.modelspace().query('DIMENSION[layer=="DRAFT_DIMENSIONS"]')[0]
    assert dimension.get_measurement() * 1200 / 3937 == pytest.approx(12, rel=1e-3)


def test_edited_outlines_replace_the_saved_ones_and_removed_ones_go(service):
    import ezdxf
    from io import StringIO
    moved = [[lng + 0.0001, lat] for lng, lat in HOUSE]

    def buildings(*objects):
        _, dxf = service(f"/api/runs/{RUN}/manual-draft", {"format": "dxf", "layers": {"observed_road_edges": collection()}, "drafting": list(objects),
                                                          "all_layers": True})
        return ezdxf.read(StringIO(dxf.decode(), newline=None)).modelspace().query('LWPOLYLINE[layer=="BUILDINGS"]')

    original = buildings()
    assert len(original) == 1
    edited = buildings({"id": "engineering_buildings:1", "layer": "engineering_buildings", "points": moved, "properties": {}})
    assert len(edited) == 1 and edited[0].get_points("xy")[0][0] > original[0].get_points("xy")[0][0] + 20
    assert len(buildings({"id": "engineering_buildings:1", "layer": "engineering_buildings", "points": [], "properties": {}, "removed": True})) == 0
    assert len(buildings({"id": "new1", "layer": "engineering_buildings", "points": moved, "properties": {}})) == 2
    status, reply = service(f"/api/runs/{RUN}/manual-draft", {"format": "dxf", "layers": {"observed_road_edges": collection()},
                                                             "drafting": [{"id": "x", "layer": "engineering_buildings", "points": HOUSE[:3], "properties": {}}]})
    assert status == 400 and "closed outline" in reply["error"]


def test_stage_two_evidence_is_weak_and_its_licence_is_respected(service):
    from engine.smart_drafting.references import stage_two_source
    frame = WorkFrame((-87.646, 41.884))
    result = service.root / "stage2_runs" / RUN / "job" / "result"
    (result / "roads").mkdir(parents=True)
    dataset = {"provider": "Test imagery", "file": "source_1.tif", "capture_date": "2025-05-01", "pixel_spacing_m": [0.15, 0.15], "horizontal_accuracy_m": None, "road_analysis_allowed": True,
               "attribution": "Test"}
    report = {"datasets": [dataset], "road_review": {"source_file": "source_1.tif", "imagery_pairing": {"baseline_length_m": 100, "paired_length_m": 5, "unresolved_length_m": 95}}}
    edge = feature("LineString", [[-87.648, 41.88403], [-87.644, 41.88403]], road_id="way/1", side="left", median_shift_m=0.4, samples=12)
    (result / "stage2_report.json").write_text(json.dumps(report), encoding="utf-8")
    (result / "roads" / "imagery_road_edge_candidates.geojson").write_text(json.dumps(collection(edge)), encoding="utf-8")
    source = service(f"/api/runs/{RUN}/drafting/context")[1]["sources"][0]
    assert source["quality"]["grade"] == "weak" and source["quality"]["edge_visibility"] == 0.05 and len(source["lines"]) == 1
    assert any("no horizontal accuracy" in reason for reason in source["quality"]["reasons"])

    (result / "stage2_report.json").write_text(json.dumps({**report, "datasets": [{**dataset, "road_analysis_allowed": False}]}), encoding="utf-8")
    blocked = stage_two_source(result, frame, [])
    assert blocked.grade == "rejected" and blocked.lines == []


def test_arc_on_a_closed_line_is_written_as_a_bulge():
    from engine.cad.drafting import corner_fit_vertices
    arc = [(0.0, 5.0), (1.464466, 1.464466), (5.0, 0.0)]
    ring = [(5.0, 0.0), (20.0, 0.0), (20.0, 15.0), (0.0, 15.0), *arc]
    vertices = corner_fit_vertices(LineString(ring), ring[:-1], [[list(point) for point in arc]])
    assert len(vertices) == 5 and vertices[-1][:2] == (0.0, 5.0) and vertices[-1][2] == pytest.approx(0.41421, abs=1e-4)
    assert corner_fit_vertices(LineString(ring), ring[:-1], []) is None
    assert Polygon(ring).contains(Point(10, 10))
