"""Exercise the multipart upload adapter and artifact allowlist."""
import json

import geopandas as gpd
import pytest
from requests import Request
from shapely.geometry import Point

from engine.plat import web as plat_web


def test_scan_multipart_returns_artifacts_and_located_field_points(tmp_path, monkeypatch):
    original = tmp_path / "observations.gpkg"
    gpd.GeoDataFrame({"street_name": ["Sample Road"], "row_width": [20]},
                     geometry=[Point(-88, 42)], crs=4326).to_file(original, layer="stations")

    def fake_scan(args, output):
        from engine.plat import draft as plat_draft

        def extract(path, previews):
            assert path.read_bytes().startswith(b"%PDF-")
            previews.mkdir(exist_ok=True)
            name = "f" * 64 + "-1.png"
            (previews / name).write_bytes(b"preview")
            return {"name": path.name, "pages": [{"page": 1, "preview": "evidence/" + name,
                                                 "candidates": [{"label": "20 ft"}]}]}

        monkeypatch.setattr(plat_draft, "extract_pdf", extract)
        return plat_draft.scan(args, output)

    from engine.plat import auto_preview as plat_auto_preview

    monkeypatch.setattr(plat_auto_preview, "osm_centerlines", lambda *_: None)
    monkeypatch.setattr(plat_web, "scan", fake_scan)
    request = Request("POST", "http://localhost/api/plats/upload", data={"field_unit": "ft", "layer": "stations"},
                      files=[("pdf", ("Sheet A.pdf", b"%PDF-demo")),
                             ("field", (original.name, original.read_bytes()))]).prepare()
    runs = tmp_path / "runs"
    result = plat_web.run_plat_upload(request.headers["Content-Type"], request.body, runs)
    assert (result["pdfs"], result["candidates"], result["field_points"]) == (1, 1, 1)
    assert result["previews"][0]["name"] == "Sheet A.pdf"
    path, content_type = plat_web.plat_artifact(runs, result["artifacts"]["map.geojson"])
    assert content_type == "application/geo+json"
    assert json.loads(path.read_text())["features"][0]["geometry"]["coordinates"] == [-88, 42]
    assert plat_web.plat_artifact(runs, result["previews"][0]["url"])[1] == "image/png"
    assert plat_web.plat_artifact(runs, result["artifacts"]["map.geojson"] + "/../Sheet A.pdf") is None
    assert len(list(runs.iterdir())) == 1


def field_package(tmp_path):
    path = tmp_path / "observations.gpkg"
    gpd.GeoDataFrame({"street_name": ["Sample Road"], "row_width": [20], "boc_width": [12]},
                     geometry=[Point(-88, 42)], crs=4326).to_file(path, layer="stations")
    return path


def test_geopackage_alone_is_enough_for_the_scan_and_preview(tmp_path, monkeypatch):
    from engine.plat import auto_preview as plat_auto_preview, draft as plat_draft

    monkeypatch.setattr(plat_auto_preview, "osm_centerlines", lambda *_: None)
    # a GeoPackage-only run must never start a PDF reader, even when Claude is selected
    monkeypatch.setattr(plat_draft, "ClaudePlatReader", lambda: pytest.fail("no PDF reader should start"))
    package = field_package(tmp_path)
    request = Request("POST", "http://localhost/api/plats/upload",
                      data={"field_unit": "ft", "layer": "stations", "reader": "claude"},
                      files=[("field", (package.name, package.read_bytes()))]).prepare()
    runs = tmp_path / "runs"
    result = plat_web.run_plat_upload(request.headers["Content-Type"], request.body, runs)
    assert result["mode"] == "scan" and result["field_points"] == 1
    assert (result["pdfs"], result["candidates"], result["errors"], result["previews"]) == (0, 0, [], [])
    path, _ = plat_web.plat_artifact(runs, result["artifacts"]["map.geojson"])
    assert json.loads(path.read_text())["features"][0]["geometry"]["coordinates"] == [-88, 42]
    assert "auto_preview.json" in result["artifacts"] and "field_observations.json" in result["artifacts"]
    # the plat-assisted DA run reads only the field observations from this run
    from engine.plat.run import extract_plat_input

    run = result["artifacts"]["map.geojson"].split("/")[2]
    fids = [row["fid"] for row in json.loads((runs / run / "field_observations.json").read_text())["observations"]]
    selected = extract_plat_input(runs, {"run_id": run, "field_ids": fids})
    assert [row["fid"] for row in selected["field"]["observations"]] == fids and fids
    assert selected["reviewed_edges"] == []


def test_upload_still_needs_a_geopackage_and_a_review_needs_its_pdfs(tmp_path):
    only_pdf = Request("POST", "http://localhost/api/plats/upload", data={"field_unit": "ft"},
                       files={"pdf": ("Sheet A.pdf", b"%PDF-demo")}).prepare()
    with pytest.raises(ValueError, match="field GeoPackage"):
        plat_web.read_upload(only_pdf.headers["Content-Type"], only_pdf.body, tmp_path)
    package = field_package(tmp_path)
    review_without_pdf = Request("POST", "http://localhost/api/plats/upload", data={"field_unit": "ft"},
                                 files=[("field", (package.name, package.read_bytes())),
                                        ("review", ("review.json", b"{}"))]).prepare()
    inputs = tmp_path / "inputs"
    inputs.mkdir()
    with pytest.raises(ValueError, match="PDFs"):
        plat_web.read_upload(review_without_pdf.headers["Content-Type"], review_without_pdf.body, inputs)
    no_unit = Request("POST", "http://localhost/api/plats/upload",
                      files=[("field", (package.name, package.read_bytes()))]).prepare()
    unit_inputs = tmp_path / "unit_inputs"
    unit_inputs.mkdir()
    with pytest.raises(ValueError, match="unit"):
        plat_web.read_upload(no_unit.headers["Content-Type"], no_unit.body, unit_inputs)


def test_status_route_announces_geopackage_only_uploads():
    from threading import Thread

    import requests
    from app import server

    with server.Server(("127.0.0.1", 0)) as app:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        try:
            status = requests.get(f"http://127.0.0.1:{app.server_port}/api/plats/status", timeout=5).json()
        finally:
            app.shutdown()
            worker.join(timeout=5)
    # the page refuses to upload to a server that does not announce this (an older process still wanting PDFs)
    assert status["available"] and status["field_only"] is True


def test_workbench_form_has_no_pdf_upload_socket():
    from pathlib import Path

    web = Path(__file__).resolve().parents[2] / "web"
    html = (web / "index.html").read_text(encoding="utf-8")
    form = html[html.index('<form id="plat-upload"'):html.index("</form>", html.index('<form id="plat-upload"'))]
    assert 'name="field"' in form and 'name="field_unit"' in form
    for gone in ('name="pdf"', 'type="file" accept=".pdf', "Plat PDFs", 'name="reader"', 'name="review"'):
        assert gone not in form
    # no script may still look up the removed inputs (a null lookup would stop the whole page script)
    scripts = "".join(path.read_text(encoding="utf-8") for path in sorted((web / "js").glob("*.js")))
    assert 'get("plat-upload")' in scripts  # guard: the scan reached the page scripts, not an empty folder
    for lookup in ('get("plat-review")', 'get("plat-reader")', 'get("plat-pdfs")', "platReview."):
        assert lookup not in html + scripts


@pytest.mark.parametrize("name,data", [("../Sheet.pdf", b"%PDF-demo"), ("Sheet.pdf", b"not a PDF")])
def test_rejects_bad_pdf_upload(tmp_path, name, data):
    request = Request("POST", "http://localhost/api/plats/upload", data={"field_unit": "ft"},
                      files={"pdf": (name, data)}).prepare()
    with pytest.raises(ValueError):
        plat_web.read_upload(request.headers["Content-Type"], request.body, tmp_path)
    assert not list(tmp_path.iterdir())



def test_live_upload_progress_reports_active_page_and_finishes(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event, Thread

    import requests
    from app import server
    from app.routes import plats as plat_routes

    reached_scan = Event()
    finish_scan = Event()

    def upload(content_type, body, runs, *, progress):
        progress("reading_field", completed=0, total=2)
        progress("claude_scan", pdf="Sheet A.pdf", completed=0, page=2, pages=4)
        reached_scan.set()
        assert finish_scan.wait(timeout=5)
        progress("assembling", completed=2)
        return {"pdfs": 2}

    monkeypatch.setattr(plat_routes, "run_plat_upload", upload)
    upload_id = "1" * 32
    with server.Server(("127.0.0.1", 0)) as app, ThreadPoolExecutor(max_workers=1) as executor:
        worker = Thread(target=app.serve_forever, daemon=True)
        worker.start()
        base = f"http://127.0.0.1:{app.server_port}/api/plats"
        url = f"{base}/progress/{upload_id}"
        try:
            assert requests.get(url, timeout=5).json() == {"stage": "waiting"}
            response = executor.submit(requests.post, f"{base}/upload",
                                       files={"pdf": ("Sheet A.pdf", b"%PDF-demo")},
                                       headers={"X-Plat-Upload-Id": upload_id}, timeout=6)
            assert reached_scan.wait(timeout=5)
            progress = requests.get(url, timeout=5).json()
            assert {key: progress[key] for key in ("stage", "pdf", "page", "pages", "completed", "total")} == {
                "stage": "claude_scan", "pdf": "Sheet A.pdf", "page": 2, "pages": 4, "completed": 0, "total": 2,
            }
            assert progress["elapsed"] >= progress["stage_elapsed"] >= 0
            assert not response.done()
            finish_scan.set()
            assert response.result(timeout=5).status_code == 201
            assert requests.get(url, timeout=5).json()["stage"] == "complete"
        finally:
            finish_scan.set()
            app.shutdown()
            worker.join(timeout=5)
