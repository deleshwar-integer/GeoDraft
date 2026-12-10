"""Test Claude plat evidence and its conversion to local drafting geometry."""
from math import pi

import pytest

from engine.plat.claude import _page_records
from engine.plat.geometry import build_edge, identity


def result(measures, turn="ccw"):
    feature = {"kind": "curve", "edge": "ROW", "road": "West August Zupec Drive",
               "curve_id": "C1", "turn": turn, "measurements": [
                   {"kind": kind, "label": str(value), "value": value, "unit": unit,
                    "status": status, "tile": 4, "box": [250, 500, 750, 800]}
                   for kind, value, unit, status in measures
               ]}
    candidates, features = _page_records({"features": [feature]}, {4: (0.4, 0.1, 0.8, 0.5)},
                                         {"sha256": "a" * 64}, 2)
    return candidates, features[0]


def test_missing_radius_is_derived_and_arc_is_compatible_with_drafter():
    candidates, curve = result([("delta", 90, "deg", "readable"),
                                ("arc_length", 25 * pi, "ft", "readable")], turn="cw")
    assert candidates[0]["box"] == pytest.approx([0.5, 0.3, 0.7, 0.42])
    assert candidates[0]["curve_id"] == "C1"
    assert curve["measurements"][0]["evidence"]["page"] == 2
    drawing = curve["drawing"]
    assert drawing["derived"]["radius"] == pytest.approx(50)
    assert drawing["status"] == "needs_review"
    edge = build_edge(drawing["local_edge"], identity)
    assert edge["radius"] == pytest.approx(50)
    assert edge["center"] == pytest.approx((0, -50))
    assert edge["sweep_deg"] == pytest.approx(90)


def test_radius_alone_is_retained_even_when_arc_cannot_be_drawn():
    candidates, curve = result([("radius", 40, "ft", "readable")], turn=None)
    assert candidates[0]["numbers"] == ["40"]
    assert curve["drawing"]["local_edge"] is None
    assert set(curve["drawing"]["missing"]) == {"curve_sweep", "turn_relative_to_start"}


def test_conflicting_arc_length_blocks_geometry():
    _, curve = result([("radius", 40, "ft", "readable"),
                       ("delta", 90, "deg", "readable"),
                       ("arc_length", 20, "ft", "readable")])
    assert curve["drawing"]["conflicting_or_ambiguous"] == ["arc_length"]
    assert curve["drawing"]["local_edge"] is None


def test_unreadable_numbers_never_become_callouts_with_values():
    candidates, curve = result([("radius", 70, "ft", "unreadable")])
    assert candidates[0]["numbers"] == []
    assert curve["measurements"][0]["value"] is None
    assert curve["drawing"]["local_edge"] is None



def test_corner_preview_uses_radius_and_matching_edge_tangents():
    from shapely.geometry import LineString, mapping

    from engine.plat.curve_map import map_curve_previews

    road = LineString([(-30, 0), (30, 0)])
    cross_road = LineString([(0, -30), (0, 30)])
    edges = [
        {"geometry": mapping(LineString([(-30, 5), (30, 5)])),
         "properties": {"feature": "ROW", "road": "Sample Road"}},
        {"geometry": mapping(LineString([(5, -30), (5, 30)])),
         "properties": {"feature": "ROW", "road": "Cross Road"}},
    ]
    curve = {"pdf_sha256": "a" * 64, "id": "1:curve:1", "road": "Sample Rd", "cross_road": "Cross Road",
             "association": "verified", "curve_role": "corner_return", "corner": "NE", "edge": "ROW",
             "measurements": [{"kind": "radius", "status": "readable", "value": 10, "unit": "m"}],
             "drawing": {}}
    lines = [("sample road", road), ("cross road", cross_road)]

    def identity_xy(x, y):
        return x, y

    previews, checks = map_curve_previews([curve], lines, edges, identity_xy, identity_xy, "test")
    assert checks[0]["preview"]
    assert checks[0]["lon_lat"] == [0, 0]
    assert previews[0]["properties"]["radius"] == 10
    assert previews[0]["properties"]["sweep_deg"] == pytest.approx(90)
    coordinates = previews[0]["geometry"]["coordinates"]
    assert sorted(coordinates[0]) == pytest.approx([5, 15])
    assert sorted(coordinates[-1]) == pytest.approx([5, 15])
    assert coordinates[0] != coordinates[-1]

    ambiguous = {**curve, "association": "needs_review"}
    previews, checks = map_curve_previews([ambiguous], lines, edges, identity_xy, identity_xy, "test")
    assert not previews
    assert not checks[0]["preview"]
    assert checks[0]["lon_lat"] is None

    previews, checks = map_curve_previews([curve], lines, edges[:1], identity_xy, identity_xy, "test")
    assert not previews
    assert "tangents" in checks[0]["message"]
    assert checks[0]["lon_lat"] == [0, 0]


def test_curve_crop_review_preserves_first_pass_and_remaps_evidence(tmp_path):
    from PIL import Image

    from engine.plat.claude import ClaudePlatReader

    path = tmp_path / "preview.png"
    Image.new("L", (400, 400), "white").save(path)
    radius = {"kind": "radius", "status": "readable", "value": 25, "unit": "ft",
              "label": "R 25", "tile": 4, "box": [100, 200, 300, 400]}
    curve = {"kind": "curve", "road": "Sample Road", "cross_road": "Cross Road", "turn": None, "edge": "ROW",
             "corner": "NE", "curve_id": None, "association": "verified", "curve_role": "corner_return"}
    scanner = object.__new__(ClaudePlatReader)
    scanner.curve_prompt = "Curve prompt"

    def read(content, prompt, schema):
        assert prompt == "Curve prompt"
        assert [block["type"] for block in content] == ["text", "image", "text", "image"]
        return {"features": [{**curve, "measurements": [radius.copy()]}], "notes": []}

    scanner._read = read
    payload = {"features": [{**curve, "measurements": [radius.copy()]}], "notes": []}
    report = {"features": [], "notes": [], "candidates": []}
    scanner._verify_curves(payload, {0: (0, 0, 1, 1), 4: (0.3, 0.3, 0.7, 0.7)},
                           path, {"sha256": "a" * 64}, 1, report)
    assert payload["features"][0]["measurements"][0]["tile"] == 4
    assert report["features"][0]["id"] == "1:curve:1"
    assert report["candidates"][0]["box"] == pytest.approx([0.32, 0.365, 0.41, 0.455])
