"""Synthetic image, geometry, guardrail, and native CAD export coverage."""
from hashlib import sha256
from io import StringIO
import json

import ezdxf
import numpy as np
import pytest

rasterio = pytest.importorskip("rasterio")
pytest.importorskip("scipy")

from pyproj import Transformer
from rasterio.transform import from_origin
from shapely import STRtree, transform
from shapely.geometry import LineString, Point, box, mapping

from engine.curve_refinement.geometry import load_candidates, junction_nodes
from engine.curve_refinement.review import LAYER, export_approved, run_fingerprint
from engine.curve_refinement.service import Config, fit, refine, rmse, validate

X, Y = 520000, 4640000
CRS = "EPSG:32616"


@pytest.fixture
def scene(tmp_path):
    to_geo = Transformer.from_crs(CRS, 4326, always_xy=True).transform
    three = [(X, Y + 3), (X + 3 - 3 / np.sqrt(2), Y + 3 - 3 / np.sqrt(2)), (X + 3, Y)]
    angle = np.linspace(np.pi, 1.5 * np.pi, 33)
    original = LineString(np.column_stack([X+3+3*np.cos(angle), Y+3+3*np.sin(angle)]))
    run = tmp_path / "draft"
    run.mkdir()

    def write(name, rows):
        features = [{"type": "Feature", "properties": properties,
                     "geometry": mapping(transform(geom, to_geo, interleaved=False))}
                    for geom, properties in rows]
        (run / f"{name}.geojson").write_text(json.dumps(
            {"type": "FeatureCollection", "features": features}), encoding="utf-8")

    write("boundary", [(box(X-30, Y-30, X+30, Y+30), {})])
    write("plat_corner_arcs", [(original, {"arc_id": 1, "kind": "Corner",
                                           "points": [to_geo(*point) for point in three]})])
    write("plat_boc_edges", [(LineString([(X, Y), (X, Y+20)]), {}),
                            (LineString([(X, Y), (X+20, Y)]), {})])
    main = LineString([(X-25, Y-4), (X+25, Y-4)])
    branch = LineString([(X-4, Y-4), (X-4, Y+25)])
    write("road_centerlines", [(main, {"level": "0"}), (branch, {"level": "0"})])
    (run / "report.json").write_text(json.dumps({"metric_crs": CRS}), encoding="utf-8")

    drawing = ezdxf.new()
    drawing.units = 6
    drawing.header["$INSBASE"] = (17, 8, 0)
    drawing.layers.new("ORIGINAL_ARCS", dxfattribs={"color": 6})
    drawing.modelspace().add_arc((X+23, Y+13), 3, 180, 270, dxfattribs={"layer": "ORIGINAL_ARCS"})
    drawing.modelspace().add_line((X+20, Y+6), (X+25, Y+6))
    drawing.saveas(run / "da_drafting.dxf")
    to_grid = Transformer.from_crs(4326, CRS, always_xy=True)
    (run / "cad_georeference.json").write_text(json.dumps({
        "drawing": {"grid_to_drawing_scale": 1.0, "metres_per_unit": 1, "offset_xy": [20, 10]},
        "transformation": {"pipeline": to_grid.definition},
    }), encoding="utf-8")

    file = tmp_path / "orthophoto.tif"
    pixel = .08
    affine = from_origin(X-12, Y+12, pixel, pixel)
    x = -12 + (np.arange(300) + .5) * pixel
    y = 12 - (np.arange(300) + .5) * pixel
    xx, yy = np.meshgrid(x, y)
    grass = ((xx >= 0) & (yy >= 0) &
             ((xx >= 5) | (yy >= 5) | ((xx-5)**2 + (yy-5)**2 < 25)))
    rgb = np.where(grass[None], np.array([155, 185, 122])[:, None, None],
                   np.array([85, 89, 88])[:, None, None]).astype("uint8")
    with rasterio.open(file, "w", driver="GTiff", width=300, height=300, count=3,
                       dtype="uint8", crs=CRS, transform=affine, photometric="RGB") as raster:
        raster.write(rgb)
        raster.update_tags(ACQUISITION_DATE="2025-04-12")
    return run, file


def test_known_radius_with_noise_and_exact_tangent(scene):
    run, _ = scene
    context = load_candidates(run)
    candidate = context[5]["BOC_1"]
    assert candidate.junction_type == "T_JUNCTION"
    assert candidate.original.radius == pytest.approx(3, abs=1e-6)
    rng = np.random.default_rng(42)
    points = candidate.arc(5).points(np.linspace(.06, .94, 41)) + rng.normal(0, .035, size=(41, 2))
    points[12] += [.8, -.7]
    refined = fit(candidate, points, Config(), .08)
    assert refined.radius == pytest.approx(5, abs=.15)
    assert rmse(refined, points) < rmse(candidate.original, points)
    metrics = validate(candidate, refined, context, Config())
    assert metrics["geometry_valid"], metrics
    for endpoint, edge in zip(refined.points([0, 1]), candidate.supports):
        assert edge.distance(Point(endpoint)) < 1e-6
    obstacle = LineString([(X+1, Y), (X+1, Y+5)])
    altered = (*context[:3], [obstacle], STRtree([obstacle]), *context[5:])
    assert not validate(candidate, refined, altered, Config())["geometry_valid"]


def test_junction_degree_and_grade():
    main = (LineString([(-10, 0), (10, 0)]), {"level": "0"})
    other = LineString([(0, -5), (0, 5)])
    assert not list(junction_nodes([main, (other, {"level": "1"})]))
    assert list(junction_nodes([main, (other, {"level": "0"})]))[0][2] == "FOUR_WAY"


def test_imagery_reports_and_no_coverage(scene):
    run, image = scene
    report = refine(run, image, Config(active_contour=True))
    item = report["curves"][0]
    assert item["status"] == "suggested", item["reason"]
    assert item["suggested_radius_m"] == pytest.approx(5, abs=.45)
    assert item["boundary_coverage"] >= .55
    assert item["geometry_valid"]
    assert item["refined_fit_rmse_m"] < item["original_fit_rmse_m"]
    assert item["image_resolution_m_per_pixel"] == pytest.approx([.08, .08])
    assert item["image_acquisition_date"] == "2025-04-12"
    assert "active_contour" in item
    json.dumps(report, allow_nan=False)
    missing = refine(run, None)["curves"][0]
    assert missing["status"] == "failed"
    assert missing["suggested_geometry"] is None
    assert "No permitted" in missing["reason"]


def test_explicit_approval_native_export_preserves_saved_cad(scene):
    run, image = scene
    original = sha256((run / "da_drafting.dxf").read_bytes()).digest()
    report = refine(run, image)
    report["base_run_fingerprint"] = run_fingerprint(run)
    with pytest.raises(ValueError, match="Accept at least one"):
        export_approved(run, report, {"BOC_1": {"action": "restored"}})
    with pytest.raises(ValueError, match="radius"):
        export_approved(run, report, {"BOC_1": {"action": "accepted", "manual_radius_m": 1000}})
    dxf = export_approved(run, report, {"BOC_1": {"action": "accepted"}})
    output = ezdxf.read(StringIO(dxf.decode()))
    assert output.units == 6
    assert output.header["$INSBASE"] == pytest.approx((17, 8, 0))
    assert len(output.modelspace().query('ARC[layer=="ORIGINAL_ARCS"]')) == 1
    suggested, = output.modelspace().query(f'ARC[layer=="{LAYER}"]')
    assert suggested.dxf.radius == pytest.approx(report["curves"][0]["suggested_radius_m"], abs=1e-6)
    assert suggested.get_xdata("IMAGE_CURVE_QC")[0].value == "BOC_1"
    assert len(output.modelspace().query("LINE")) == 1
    assert sha256((run / "da_drafting.dxf").read_bytes()).digest() == original
    report["base_run_fingerprint"] = "stale"
    with pytest.raises(ValueError, match="differs"):
        export_approved(run, report, {"BOC_1": {"action": "accepted"}})


def test_workbench_upload_review_and_export(scene, tmp_path, monkeypatch):
    from threading import Thread

    import requests
    from app import config, server

    run, image = scene
    run_id = "a" * 32
    run.rename(tmp_path / run_id)
    monkeypatch.setattr(config, "RUNS", tmp_path)
    monkeypatch.setattr(config, "CURVE_RUNS", tmp_path / "refinements")
    with server.Server(("127.0.0.1", 0)) as app:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        endpoint = f"http://127.0.0.1:{app.server_port}/api/runs/{run_id}/curve-refinement"
        headers = {"Content-Type": "image/tiff", "X-Imagery-Source": "Survey%20orthophoto"}
        try:
            upload = image.read_bytes()
            unpermitted = requests.post(endpoint, data=upload, headers=headers, timeout=15)
            assert unpermitted.status_code == 422
            headers["X-Imagery-Permission"] = "analyze"
            response = requests.post(endpoint, data=upload, headers=headers, timeout=15)
            assert response.status_code == 201, response.text
            report = response.json()
            curve, = report["curves"]
            assert curve["status"] == "suggested"
            assert curve["image_source"] == "Survey orthophoto"
            batch = endpoint + "/" + report["batch_id"]
            assert requests.get(batch, timeout=15).json() == report
            patch = requests.get(batch + "/" + curve["image_preview"]["file"], timeout=15)
            assert patch.headers["Content-Type"] == "image/png"
            assert patch.content.startswith(b"\x89PNG")
            edit = requests.post(batch + "/edit", json={"curve_id": "BOC_1", "radius_m": 4.2}, timeout=15)
            assert edit.status_code == 200, edit.text
            assert edit.json()["radius_m"] == pytest.approx(4.2)
            export = requests.post(batch + "/export", json={
                "BOC_1": {"action": "accepted", "manual_radius_m": 4.2}}, timeout=15)
            assert export.status_code == 200, export.text[:400]
            drawing = ezdxf.read(StringIO(export.content.decode()))
            accepted, = drawing.modelspace().query(f'ARC[layer=="{LAYER}"]')
            assert accepted.dxf.radius == pytest.approx(4.2, abs=1e-5)
        finally:
            app.shutdown()
            worker.join(timeout=5)


def test_reference_benchmark_counts_actual_geometries(scene):
    from engine.curve_refinement.benchmark import evaluate

    run, image = scene
    report = refine(run, image)
    candidate = load_candidates(run)[5]["BOC_1"]
    to_geo = Transformer.from_crs(CRS, 4326, always_xy=True).transform
    reference = mapping(transform(candidate.arc(5).line, to_geo, interleaved=False))
    result = evaluate(report, {"BOC_1": {"geometry": reference, "radius_m": 5,
                                             "manual_seconds": 30, "assisted_seconds": 20}})
    assert result["improved_fraction"] == 1
    assert result["final_geometry_rmse_mean_m"] < result["original_geometry_rmse_mean_m"]
    assert result["mean_review_time_saved_s"] == 10


def test_workbench_automatic_imagery(scene, tmp_path, monkeypatch):
    from threading import Thread

    import requests
    from app import config, server
    from engine.curve_refinement import web
    from engine.curve_refinement.automatic_imagery import Window

    run, image = scene
    run_id = "b" * 32
    run.rename(tmp_path / run_id)
    monkeypatch.setattr(config, "RUNS", tmp_path)
    monkeypatch.setattr(config, "CURVE_RUNS", tmp_path / "refinements")

    def acquire(context, config):
        corner, = context[5].values()
        return {corner.junction_id: Window(image.read_bytes(), "2025-04-12", .08, "fixture-1")}

    def overview(boundary):
        assert boundary.area > 0
        return {"source": web.SOURCE, "image_url": "data:image/png;base64,fixture"}

    monkeypatch.setattr(web, "acquire_windows", acquire)
    monkeypatch.setattr(web, "overview", overview)
    with server.Server(("127.0.0.1", 0)) as app:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        base = f"http://127.0.0.1:{app.server_port}"
        try:
            boundary = json.loads((tmp_path / run_id / "boundary.geojson").read_bytes())
            preview = requests.post(base + "/api/curve-imagery/preview", json=boundary, timeout=10)
            assert preview.status_code == 200, preview.text
            assert preview.json()["source"] == web.SOURCE
            route = base + f"/api/runs/{run_id}/curve-refinement"
            report = requests.post(route + "?imagery=auto", timeout=10)
            assert report.status_code == 201, report.text
            result = report.json()
            assert result["imagery_mode"] == "automatic"
            assert result["summary"]["curves_with_imagery"] == 1
            curve, = result["curves"]
            assert curve["status"] == "suggested"
            assert curve["image_capture"] == "fixture-1"
            assert curve["image_acquisition_date"] == "2025-04-12"
            url = route + f"/{result['batch_id']}/{curve['image_preview']['file']}"
            assert requests.get(url, timeout=10).content.startswith(b"\x89PNG")
        finally:
            app.shutdown()
            worker.join(timeout=5)


def test_reference_arc_requires_two_reviewed_approaches(scene):
    from engine.imagery_reference.benchmark import authorized
    from engine.imagery_reference.raster import RasterSource, RasterStack, reference_acquirer

    run, image = scene
    support = run / "imagery_reference_support.geojson"
    base = json.loads((run / "plat_boc_edges.geojson").read_bytes())
    support.write_text(json.dumps({**base, "features": base["features"][:1]}), encoding="utf-8")
    report = refine(run, image)
    assert not report["summary"]["eligible_curves"]
    assert any("Both tangent approaches" in item["reason"] for item in report["ineligible_curves"])

    support.write_text(json.dumps(base), encoding="utf-8")
    source = RasterSource(image, authorized())
    geo = Transformer.from_crs(CRS, 4326, always_xy=True)
    stack = RasterStack([source], CRS, geo.transform_bounds(X-10, Y-10, X+10, Y+10))
    report = refine(run, None, acquire=reference_acquirer(stack))
    curve, = report["curves"]
    assert curve["status"] == "suggested", curve["reason"]
    assert curve["image_acquisition_date"] == "2025-04-12"
    assert {item["action"] for item in curve["approach_end_suggestions"]} == {"trim"}
