"""Regression tests for dimensional drafting and independent placement checks."""
import json
import subprocess
import sys

import ezdxf
import geopandas as gpd
from shapely.geometry import Point

from engine.plat.geometry import placement
from engine.plat.pdf import candidate_label, index_pdf


def test_plat_draft_round_trip(tmp_path):
    pdf = tmp_path / "reviewed-sheet.pdf"
    pdf.write_bytes(b"example source used to check the reviewed source hash")
    package = tmp_path / "measurement.gpkg"
    gpd.GeoDataFrame(
        {"street_name": ["Test Rd", "Test Rd", "Other Road"], "row_width": [20, 21, 20],
         "boc_width": [10, 10, 10]},
        geometry=[Point(-88, 42), Point(-88, 42.0001), Point(-88, 42.0002)], crs=4326,
    ).to_file(package, layer="observations")
    evidence = {"pdf_sha256": index_pdf(pdf)["sha256"], "page": 1, "box": [0.1, 0.1, 0.2, 0.2],
                "label": "example callout"}
    def edge(name, kind, **dimensions):
        return {"id": name, "feature": "ROW", "geometry": kind, "evidence": evidence, **dimensions}
    review = {
        "unit": "ft", "width_tolerance": 0.1,
        "sections": [{
            "id": "section", "road": "Test Road", "field_fids": [1, 2],
            "row_width": {"value": 20, "evidence": evidence},
            "edges": [
                edge("south", "line", start=[0, 0], end=[40, 0]),
                edge("north", "line", start=[0, 20], end=[40, 20]),
                edge("curb", "line", feature="BOC", start=[0, 4], end=[40, 4]),
                edge("pavement", "line", feature="EOC", start=[0, 6], end=[40, 6]),
                edge("bend", "arc", center=[40, 8], start=[40, 0], radius=8,
                     sweep_deg=90, end=[48, 8], dimension_tolerance=0.001),
            ],
            "cross_sections": [{"left": [10, 20], "right": [10, 0], "edges": ["north", "south"],
                                "tolerance": 0.01}],
        }],
        "joins": [{"edges": ["south", "bend"], "ends": [1, 0], "tolerance": 0.01}],
    }
    review_file = tmp_path / "review.json"
    review_file.write_text(json.dumps(review), encoding="utf-8")
    output = tmp_path / "completed"
    result = subprocess.run(
        [sys.executable, "-B", "-m", "engine.plat.draft", "draft", "--pdf", str(pdf), "--field",
         str(package), "--field-unit", "ft", "--review", str(review_file), "--output", str(output)],
        capture_output=True, text=True, check=False,
    )
    assert result.returncode == 0, result.stderr
    report = json.loads((output / "comparison.json").read_text())
    assert report["matches"] == 1
    assert report["comparable"] == 2
    assert report["checks"][1]["difference"] == 1
    assert report["unassigned"][0]["status"] == "plat_road_missing"
    validation = json.loads((output / "validation.json").read_text())
    assert validation["placement"]["status"] == "local_draft"
    assert validation["joins"][0]["status"] == "match"
    drawing = ezdxf.readfile(output / "plat_draft.dxf")
    assert drawing.units == 2
    assert drawing.layers.get("PLAT_BOC").dxf.color == 5
    assert drawing.layers.get("PLAT_EOC").dxf.color == 6
    assert set(entity.dxf.layer for entity in drawing.modelspace().query("LINE")) == {
        "PLAT_ROW", "PLAT_BOC", "PLAT_EOC"}
    assert drawing.modelspace().query("ARC").first.dxf.radius == 8
    assert len(drawing.modelspace().query("DIMENSION")) == 2
    overlay = json.loads((output / "map.geojson").read_text())
    assert all(feature["geometry"]["type"] == "Point" for feature in overlay["features"])


def test_control_check_is_excluded_from_fit():
    definition = {
        "crs": "EPSG:26916", "tolerance": 0.05,
        "points": [
            {"id": "a", "role": "fit", "local": [0, 0], "grid": [500000, 4640000]},
            {"id": "b", "role": "fit", "local": [0, 100], "grid": [499900, 4640000]},
            {"id": "c", "role": "check", "local": [50, 0], "grid": [500000, 4640051]},
        ],
    }
    transform, _, report = placement(definition, "m")
    assert report["status"] == "control_conflict"
    assert abs(transform((50, 0))[1] - 4640050) < 1e-7
    assert abs(report["residuals"][-1]["residual"] - 1) < 1e-7


def test_ocr_keeps_radius_and_setback_as_independent_unapproved_candidates():
    def candidate(text):
        return candidate_label({"text": text, "id": "1:3",
                                "words": [{"box": [10, 20, 30, 10]}]}, 100, 100)

    assert candidate("RAD. 24'")["hints"] == ["radius_hint"]
    assert candidate("24' BLDG. LINE")["hints"] == ["setback_hint"]
    assert candidate("24'")["hints"] == []
    assert candidate("24'")["box"] == [0.1, 0.2, 0.4, 0.3]
    assert candidate("24'")["status"] == "needs_review"


def test_command_line_scan_needs_only_the_geopackage_but_draft_still_needs_pdfs(tmp_path):
    package = tmp_path / "measurement.gpkg"
    gpd.GeoDataFrame({"street_name": ["Test Rd"], "row_width": [20]}, geometry=[Point(-88, 42)],
                     crs=4326).to_file(package, layer="observations")
    command = [sys.executable, "-B", "-m", "engine.plat.draft"]
    output = tmp_path / "scan"
    scan = subprocess.run([*command, "scan", "--field", str(package), "--field-unit", "ft", "--output", str(output)],
                          capture_output=True, text=True, check=False)
    assert scan.returncode == 0, scan.stderr
    assert json.loads((output / "plat_candidates.json").read_text())["pdfs"] == []
    assert len(json.loads((output / "field_observations.json").read_text())["observations"]) == 1
    draft = subprocess.run([*command, "draft", "--field", str(package), "--field-unit", "ft", "--review", "x.json",
                            "--output", str(tmp_path / "draft")], capture_output=True, text=True, check=False)
    assert draft.returncode == 2 and "--pdf" in draft.stderr
