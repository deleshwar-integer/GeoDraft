import base64
from http.client import HTTPConnection
from io import BytesIO
import json
from threading import Thread

import numpy as np
from PIL import Image, ImageDraw
import pytest
from pyproj import CRS, Transformer
from shapely.geometry import Polygon, box, mapping, shape

from engine.boundary.core import BoundaryError
from engine.boundary.upload import MAX_UPLOAD, convert_boundary
from engine.boundary.georeference import georeference
from app.server import Server


CORNERS = {
    "top_left": [77.21, 28.64], "top_right": [77.23, 28.64],
    "bottom_right": [77.23, 28.62], "bottom_left": [77.21, 28.62],
}
REFERENCE = {"mode": "image_corners", "corners": CORNERS, "confirmed": True}


def raster(kind="PNG", *, two=False, blank=False, noise=False, hole=False):
    image = Image.new("RGB", (400, 250), "white")
    draw = ImageDraw.Draw(image)
    if not blank:
        draw.rectangle((30, 30, 145, 150), outline="red", width=5)
        if two:
            draw.rectangle((210, 40, 365, 170), outline="red", width=5)
        if hole:
            draw.rectangle((60, 60, 90, 100), outline="red", width=4)
    if noise:
        draw.line([(180, 40), (270, 80), (231, 113)], fill="red", width=5)
        draw.rectangle((18, 190, 21, 193), fill="red")
    stream = BytesIO()
    image.save(stream, format=kind)
    return stream.getvalue()


@pytest.mark.parametrize("kind,extension", [("JPEG", "jpg"), ("PNG", "png")])
def test_image_conversion(kind, extension):
    result = convert_boundary(raster(kind, two=True, noise=True), "areas." + extension,
                              "image/" + kind.lower(), REFERENCE)
    assert result.status == "requires_review"
    assert result.metadata["requires_user_review"]
    assert result.metadata["max_residual_m"] < .01
    assert result.as_response()["zone_count"] == 2
    assert len(result.preview["polygons"]) == 2
    assert [feature["properties"]["zone_id"] for feature in result.geojson["features"]] == ["zone_1", "zone_2"]
    assert all(shape(feature["geometry"]).is_valid for feature in result.geojson["features"])


def test_detects_nested_hole():
    result = convert_boundary(raster(hole=True), "hole.png", reference=REFERENCE)
    assert len(result.geojson["features"][0]["geometry"]["coordinates"]) == 2


@pytest.mark.parametrize(("content", "filename", "reference", "code"), [
    (raster(blank=True, noise=True), "open.png", REFERENCE, "boundary_not_detected"),
    (b"\x89PNG\r\n\x1a\ninvalid", "bad.png", REFERENCE, "invalid_image"),
    (b"bad", "bad.jpg", REFERENCE, "invalid_image"),
    (b"%PDF-1.7", "boundary.pdf", None, "unsupported_input"),
    (raster(), "image.geojson", None, "format_mismatch"),
    (b" " * (MAX_UPLOAD + 1), "huge.png", REFERENCE, "upload_too_large"),
    (b"{", "bad.geojson", None, "invalid_geojson"),
    (raster(), "image.png", {**REFERENCE, "confirmed": False}, "invalid_geographic_reference"),
    (raster(), "image.png", {**REFERENCE, "corners": {}}, "invalid_geographic_reference"),
    (raster(), "image.png", {**REFERENCE, "corners": {**CORNERS, "top_left": [10, 100]}}, "invalid_geographic_reference"),
    (raster(), "image.png", {**REFERENCE, "corners": {**CORNERS, "top_left": [float("nan"), 5]}}, "invalid_geographic_reference"),
])
def test_invalid_inputs(content, filename, reference, code):
    with pytest.raises(BoundaryError) as error:
        convert_boundary(content, filename, reference=reference)
    assert error.value.code == code


def test_image_pixel_limit(monkeypatch):
    monkeypatch.setattr("engine.boundary.image.MAX_PIXELS", 5_000)
    with pytest.raises(BoundaryError, match="megapixel"):
        convert_boundary(raster(), "large.png", reference=REFERENCE)


def test_exif_coordinates_use_displayed_orientation():
    image = Image.open(BytesIO(raster()))
    exif = image.getexif()
    exif[274] = 6
    stream = BytesIO()
    image.save(stream, "JPEG", exif=exif)
    result = convert_boundary(stream.getvalue(), "rotated.jpg", reference=REFERENCE)
    assert (result.preview["width"], result.preview["height"]) == (250, 400)


@pytest.mark.parametrize("document", [
    mapping(box(77.21, 28.62, 77.23, 28.64)),
    {"type": "Feature", "geometry": mapping(box(77.21, 28.62, 77.23, 28.64)), "properties": {}},
])
def test_single_geojson(document):
    result = convert_boundary(json.dumps(document).encode(), "one.geojson")
    assert result.as_response()["zone_count"] == 1
    assert result.status == "success"


def test_multipolygon_and_collection_preserve_properties_and_hole():
    from shapely.geometry import MultiPolygon

    a = box(77, 28, 77.01, 28.01)
    b = Polygon(box(77.02, 28, 77.03, 28.01).exterior.coords,
                [box(77.022, 28.002, 77.025, 28.005).exterior.coords])
    feature = {"type": "Feature", "geometry": mapping(MultiPolygon([a, b])),
               "properties": {"name": "Service region"}}
    result = convert_boundary(json.dumps({"type": "FeatureCollection", "features": [feature]}).encode())
    first, second = result.geojson["features"]
    assert first["properties"]["name"] == second["properties"]["name"] == "Service region"
    assert shape(first["geometry"]).equals(a)
    assert shape(second["geometry"]).equals(b)


@pytest.mark.parametrize("geometry", [
    mapping(box(100, 110, 101, 111)),
    mapping(Polygon([(0, 0), (1, 1), (1, 0), (0, 1)])),
])
def test_reject_entire_collection_if_any_feature_invalid(geometry):
    document = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": mapping(box(0, 0, 1, 1))},
        {"type": "Feature", "geometry": geometry},
    ]}
    with pytest.raises(BoundaryError) as error:
        convert_boundary(json.dumps(document).encode())
    assert error.value.code == "invalid_geometry"


def test_mixed_geojson_uses_only_area_features():
    document = {"type": "FeatureCollection", "features": [
        {"type": "Feature", "geometry": mapping(box(0, 0, 1, 1))},
        {"type": "Feature", "geometry": {"type": "Point", "coordinates": [0, 0]}},
        {"type": "Feature", "geometry": {"type": "LineString", "coordinates": [[0, 0], [2, 1]]}},
    ]}
    result = convert_boundary(json.dumps(document).encode())
    assert len(result.geojson["features"]) == 1


def test_projected_geojson():
    geometry = mapping(box(0, 0, 1000, 1000))
    geometry["crs"] = {"type": "name", "properties": {"name": "EPSG:3857"}}
    result = convert_boundary(json.dumps(geometry).encode())
    assert shape(result.geojson["features"][0]["geometry"]).bounds[2] == pytest.approx(.00898315)


def perspective_points(pixels):
    local = CRS.from_proj4("+proj=aeqd +lon_0=77.22 +lat_0=28.63 +datum=WGS84 +units=m")
    project = Transformer.from_crs(local, 4326, always_xy=True)

    def map_pixel(pixel):
        x, y = pixel
        denominator = 1 + .001 * x + .0004 * y
        return project.transform((2 * x - 200) / denominator, (130 - 2 * y) / denominator)

    return [{"pixel": point, "geographic": map_pixel(point)} for point in pixels], map_pixel


def test_perspective_control_point_accuracy():
    points, expected = perspective_points([(5, 5), (375, 25), (365, 235), (15, 230), (180, 100), (265, 165)])
    polygon = box(40, 40, 300, 160)
    zones, metadata, warnings = georeference(
        [polygon], (400, 250), {"mode": "control_points", "points": points})
    # 1e-7 degrees is approximately a centimeter at this latitude.
    assert np.allclose(zones[0].polygon.exterior.coords, [expected(p) for p in polygon.exterior.coords],
                       rtol=0, atol=1e-7)
    assert metadata["max_residual_m"] < .01
    assert metadata["max_residual_px"] < .01
    assert len(warnings) == 1


def test_rejects_degenerate_and_inconsistent_matches():
    collinear, _ = perspective_points([(10, 20), (40, 20), (60, 20), (130, 20)])
    inconsistent, _ = perspective_points([(5, 5), (375, 25), (365, 235), (15, 230), (180, 100)])
    inconsistent[-1]["geographic"] = [77.23, 28.64]
    for points, code in [(collinear, "invalid_geographic_reference"), (inconsistent, "georeferencing_error")]:
        with pytest.raises(BoundaryError) as error:
            georeference([box(40, 40, 100, 100)], (400, 250),
                         {"mode": "control_points", "points": points})
        assert error.value.code == code


@pytest.fixture
def local_api(monkeypatch):
    with Server(("127.0.0.1", 0)) as server:
        calls = []
        monkeypatch.setattr(server, "start_job", lambda *args: calls.append(args) or "mock-job")
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()

        def post(path, data):
            connection = HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            try:
                connection.request("POST", path, json.dumps(data), {"Content-Type": "application/json"})
                response = connection.getresponse()
                return response.status, json.load(response)
            finally:
                connection.close()

        try:
            yield post, calls
        finally:
            server.shutdown()
            worker.join()


def test_jpg_upload_never_uses_geojson_parser(local_api, monkeypatch):
    post, calls = local_api

    def unexpected(content):
        pytest.fail("Image bytes reached the GeoJSON parser")

    monkeypatch.setattr("engine.boundary.upload.parse_geojson", unexpected)
    upload = {"filename": "boundary.jpg", "mime": "image/jpeg",
              "content_base64": base64.b64encode(raster("JPEG")).decode()}
    status, response = post("/api/boundary/convert", upload)
    assert status == 422
    assert response["code"] == "missing_geographic_reference"
    assert "requires geographic reference coordinates" in response["error"]
    assert not calls

    status, response = post("/api/boundary/convert", {**upload, "reference": REFERENCE})
    assert status == 200
    request = {"conversion_id": response["conversion_id"], "network_type": "walk",
               "cad": {"target_crs": "EPSG:32643", "drawing_unit": "metre"}}
    assert post("/api/runs", request)[0] == 409
    assert post("/api/runs", {**request, "approved": "true"})[0] == 409
    assert post("/api/runs", {**request, "approved": True})[0] == 202
    assert calls and calls[0][0] == "walk"
    assert json.loads(calls[0][1]) == response["geojson"]


def test_new_runs_require_a_user_boundary(local_api):
    post, calls = local_api
    cad = {"target_crs": "EPSG:32643", "drawing_unit": "metre"}
    for endpoint in ("/api/runs", "/api/crs"):
        status, failure = post(endpoint, {"cad": cad})
        assert status == 422 and failure["code"] == "missing_boundary"
    with open("data/sample_boundary.geojson", encoding="utf-8") as file:
        supplied = file.read()
    assert post("/api/runs", {"cad": cad, "boundary": supplied})[0] == 202
    assert json.loads(calls[0][1])["type"] == "FeatureCollection"
    assert post("/api/runs", {"cad": cad, "boundary": supplied, "base_point": [77.22, 90]})[0] == 400
    assert len(calls) == 1
    anchor = [77.22, 28.631]
    assert post("/api/runs", {"cad": cad, "boundary": supplied, "base_point": anchor})[0] == 202
    boundary = json.loads(calls[1][1])
    assert boundary["features"][0]["properties"]["cad_base_point"] == anchor
    assert post("/api/runs", {"cad": cad, "boundary": boundary})[0] == 202
    assert json.loads(calls[2][1]) == boundary



def test_cad_preview_and_run_default_to_project_location(local_api):
    post, calls = local_api
    cad = {"target_crs": "EPSG:32643", "drawing_unit": "foot", "reference_circle": True}
    with open("data/sample_boundary.geojson", encoding="utf-8") as file:
        boundary = file.read()
    payload = {"base_point": [77.216, 28.631], "boundary": boundary, "cad": cad}
    status, automatic = post("/api/crs", {"boundary": boundary})
    assert status == 200
    assert automatic["selection"] == "automatic"
    assert automatic["selected"]["id"] == "EPSG:32643"
    assert automatic["drawing"]["unit"] == "metre"
    assert post("/api/runs", {"boundary": boundary})[0] == 202
    assert calls.pop()[-1] == {}
    status, preview = post("/api/crs", payload)
    assert status == 200
    assert preview["selected"]["id"] == "EPSG:32643"
    assert preview["drawing"]["unit"] == "foot"
    assert preview["base_point"]["longitude"] == 77.216
    assert preview["base_point"]["latitude"] == 28.631
    assert not calls
    assert post("/api/runs", payload)[0] == 202
    assert calls[0][-1] == cad
    for path in ("/api/crs", "/api/runs"):
        status, failure = post(path, {"boundary": boundary, "cad": {"target_crs": "EPSG:2263", "drawing_unit": "US survey foot"}})
        assert status == 422 and failure["code"] == "target_outside_area"
    assert len(calls) == 1


def test_cad_catalog_search_by_code_name_and_autocad_alias(local_api, tmp_path, monkeypatch):
    from engine.cad import crs as cad_crs

    mapper = tmp_path / "NameMapper.csv"
    mapper.write_text("GenericId,NameType,Flavor,NumericId,NameId\n"
                      "100,16,EPSG,2264,NAD83 / North Carolina (ftUS)\n"
                      "100,16,Autodesk,0,NC83F\n", encoding="utf-8")
    monkeypatch.setenv("AUTOCAD_CRS_NAME_MAPPER", str(mapper))
    cad_crs._autocad_names.cache_clear()
    post, calls = local_api
    try:
        for query in ("EPSG:2264", "NC83F", "NAD83 North Carolina"):
            status, result = post("/api/crs/search", {"query": query})
            assert status == 200
            matches = {item["id"]: item for item in result["results"]}
            assert matches["EPSG:2264"]["autocad_names"] == ["NC83F"]
            assert matches["EPSG:2264"]["units"] == "US survey foot"
        status, result = post("/api/crs/search", {"query": "EPSG:2264"})
        assert status == 200 and [item["id"] for item in result["results"]] == ["EPSG:2264"]
        status, result = post("/api/crs/search", {"query": "North Carolina"})
        assert status == 200
        assert {"metre", "US survey foot"}.issubset(item["units"] for item in result["results"])
        status, result = post("/api/crs/search", {"query": ""})
        assert status == 200 and result["results"] == []
        assert cad_crs.cad_options({"target_crs": "NC83F", "drawing_unit": "US survey foot"})
        assert not calls
    finally:
        cad_crs._autocad_names.cache_clear()
        cad_crs._target_crs.cache_clear()

def test_stage_two_job_uses_the_selected_completed_run(monkeypatch, tmp_path):
    from types import SimpleNamespace
    from uuid import uuid4

    from app import config, server as workbench

    runs = tmp_path / "phase_one"
    monkeypatch.setattr(config, "RUNS", runs)
    folders = []

    def make_detail(root, source, destination):
        folders.append((source, destination))
        return SimpleNamespace(process=SimpleNamespace(poll=lambda: 0))

    monkeypatch.setattr(workbench, "StageTwoJob", make_detail)
    with workbench.Server(("127.0.0.1", 0)) as server:
        first, second = uuid4().hex, uuid4().hex
        with pytest.raises(ValueError, match="Complete Stage 1"):
            server.start_stage_two(first)
        for run_id in (first, second):
            server.jobs[run_id] = SimpleNamespace(
                process=SimpleNamespace(poll=lambda: 0), folder=runs / run_id
            )
            server.start_stage_two(run_id)
        server.start_stage_two(first)
    for (source, destination), run_id in zip(folders, (first, second, first), strict=True):
        assert source == runs / run_id
        assert destination.parent == tmp_path / "stage2_runs" / run_id
        assert not destination.is_relative_to(source)
    assert folders[0][1] != folders[2][1]
