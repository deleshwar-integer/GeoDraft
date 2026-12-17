"""Width, placement and reference corrections. The verified width must survive every one of them."""
from math import cos, radians, sin

import numpy as np
import pytest
from shapely.geometry import LineString, Point

from engine.smart_drafting.analysis import analyse
from engine.smart_drafting.model import make_line
from engine.smart_drafting.quality import grade_supplied
from engine.smart_drafting.references import Source
from engine.smart_drafting.roads import cross_sections
from tests.smart_drafting.scenes import FOOT, FRAME, line, road, scene

WIDTH = 20 * FOOT
VERIFIED = [("Elm", WIDTH, (50, 0))]


def reference(*paths, kind="survey", accuracy=0.05, points=()):
    lines = [{"points": FRAME.to_lonlat(path).tolist()} for path in paths]
    marks = [{"id": str(index), "label": f"P{index}", "at": FRAME.to_lonlat([point])[0].tolist()} for index, point in enumerate(points)]
    return Source("ref", "Test survey", kind, grade_supplied(kind, accuracy), lines, marks)


def find(result, *kinds):
    found = [item for item in result["conditions"] if item["type"] in kinds]
    assert len(found) == 1, result["summary"]["by_type"]
    return found[0]


def applied(lines, item):
    """The drawing after accepting the chosen candidate."""
    changes = {change["line_id"]: change for candidate in item["candidates"] if candidate["chosen"] for change in candidate["changes"]}
    return [make_line(FRAME, old.id, old.layer, changes[old.id]["points"], old.properties) if old.id in changes else old for old in lines]


def widths(lines):
    centre = next(item for item in lines if item.layer == "plat_boc_centerlines")
    return np.array([section.width for section in cross_sections(centre, [item for item in lines if item.layer == "plat_boc_edges"])])


def test_right_width_in_the_wrong_place_moves_both_edges_and_the_centreline():
    lines = road("Elm", WIDTH, step=20)
    shift = 2 * FOOT
    survey = reference([(-5, WIDTH / 2 + shift), (105, WIDTH / 2 + shift)], [(-5, -WIDTH / 2 + shift), (105, -WIDTH / 2 + shift)])
    item = find(analyse(scene(lines, widths=VERIFIED, sources=[survey])), "paired_displacement")
    assert item["strategy"] in ("paired_correction", "segment_translation")
    assert item["explanation"]["verified_width_m"] == pytest.approx(WIDTH, abs=1e-4)
    assert item["explanation"]["displacement_m"] == pytest.approx(shift, abs=1e-3)
    after = applied(lines, item)
    assert np.abs(widths(after) - WIDTH).max() < 1e-4
    for old, new in zip(lines, after):
        assert (new.xy - old.xy)[:, 1] == pytest.approx(np.full(len(old.xy), shift), abs=1e-3)


def test_joined_end_holds_while_the_rest_of_the_road_moves():
    lines = [*road("Elm", WIDTH, step=20), line("next", "plat_boc_edges", [(100, WIDTH / 2), (140, WIDTH / 2)], road="Elm")]
    survey = reference([(-5, WIDTH / 2 + 0.6), (105, WIDTH / 2 + 0.6)], [(-5, -WIDTH / 2 + 0.6), (105, -WIDTH / 2 + 0.6)])
    item = next(item for item in analyse(scene(lines, widths=VERIFIED, sources=[survey]))["conditions"] if item["type"] == "paired_displacement" and "next" not in item["line_ids"])
    assert item["strategy"] == "paired_correction" and item["explanation"]["fixed_anchors"] >= 1
    after = {item.id: item for item in applied(lines, item)}
    assert after["Elm:left"].xy[-1] == pytest.approx(lines[0].xy[-1], abs=1e-9)
    assert after["Elm:left"].xy[0][1] == pytest.approx(WIDTH / 2 + 0.6, abs=1e-3)


def test_one_edge_off_the_verified_width_moves_alone():
    lines = road("Elm", WIDTH, left=[(40, 60, 0.4)])
    item = find(analyse(scene(lines, widths=VERIFIED)), "width_deviation")
    assert item["measurements"]["case"] == "single_edge" and item["measurements"]["error_m"] == pytest.approx(0.4, abs=0.01)
    after = {item.id: item for item in applied(lines, item)}
    assert after["Elm:right"].lonlat == lines[1].lonlat and after["Elm:centre"].lonlat == lines[2].lonlat
    assert np.abs(widths(list(after.values())) - WIDTH).max() < 0.03
    # Far from the problem every coordinate is exactly what it was.
    assert after["Elm:left"].lonlat[:2] == lines[0].lonlat[:2] and after["Elm:left"].lonlat[-2:] == lines[0].lonlat[-2:]


def test_both_edges_off_the_verified_width():
    lines = road("Elm", WIDTH, left=[(40, 60, 0.3)], right=[(40, 60, 0.3)])
    item = find(analyse(scene(lines, widths=VERIFIED)), "width_deviation")
    assert item["measurements"]["case"] == "both_edges"
    assert np.abs(widths(applied(lines, item)) - WIDTH).max() < 0.03


def test_width_that_changes_between_survey_points_is_not_an_error():
    """The survey step draws a straight change between two field widths, also across centreline parts."""
    xs = np.array([0.0, 50, 100])
    half = np.interp(xs, [0, 100], [3.0, 4.0])
    lines = [line("l1", "plat_boc_edges", np.column_stack((xs, half)), road="Elm"), line("r1", "plat_boc_edges", np.column_stack((xs, -half)), road="Elm"),
             line("c1", "plat_boc_centerlines", [(0, 0), (48, 0)], road="Elm"), line("c2", "plat_boc_centerlines", [(100, 0), (52, 0)], road="Elm")]
    result = analyse(scene(lines, widths=[("Elm", 6.0, (0, 0)), ("Elm", 8.0, (100, 0))]))
    assert "width_deviation" not in result["summary"]["by_type"]


def test_width_holds_around_a_bend():
    """Edges that are exactly parallel on a bend are right, although a line across the corner is longer."""
    turn = radians(20)
    centre = np.array([(0, 0), (60, 0), (60 + 60 * cos(turn), 60 * sin(turn))])
    path = LineString(centre)
    lines = [line("c", "plat_boc_centerlines", centre, road="Elm")]
    lines += [line(name, "plat_boc_edges", np.array(path.offset_curve(side * WIDTH / 2, join_style="mitre").coords), road="Elm") for name, side in (("l", 1), ("r", -1))]
    assert analyse(scene(lines, widths=VERIFIED))["conditions"] == []


def test_centreline_off_the_middle_moves_and_the_edges_stay():
    lines = road("Elm", WIDTH, step=20, shift=0.5)
    item = find(analyse(scene(lines, widths=VERIFIED)), "centreline_offset")
    after = applied(lines, item)
    assert item["strategy"] == "align" and after[0].lonlat == lines[0].lonlat and after[1].lonlat == lines[1].lonlat
    assert after[2].xy[:, 1] == pytest.approx(np.full(len(lines[2].xy), 0.5), abs=1e-3)


def test_road_may_lie_off_the_middle_of_its_right_of_way():
    right_of_way = [line(name, "plat_row_edges", [(0, y), (100, y)], road="Elm") for name, y in (("row-left", 10), ("row-right", -8.8))]
    assert analyse(scene([*road("Elm", WIDTH, step=100), *right_of_way], widths=VERIFIED))["conditions"] == []


def test_usable_reference_cannot_change_a_verified_width():
    lines = road("Elm", WIDTH, step=20)
    data = reference([(-5, WIDTH / 2 + 0.6), (105, WIDTH / 2 + 0.6)], [(-5, -WIDTH / 2), (105, -WIDTH / 2)], kind="reference", accuracy=0.2)
    item = next(item for item in analyse(scene(lines, widths=VERIFIED, sources=[data]))["conditions"] if item["type"] in ("reference_mismatch", "edge_displacement"))
    alone = [candidate for candidate in item["candidates"] if candidate["strategy"] == "align"]
    assert alone and not alone[0]["valid"] and "verified" in alone[0]["violations"][0]
    assert np.abs(widths(applied(lines, item)) - WIDTH).max() < 1e-4


def test_edge_without_a_verified_width_follows_the_reference():
    lines = road("Elm", WIDTH, step=20)
    survey = reference([(-5, WIDTH / 2 + 0.6), (105, WIDTH / 2 + 0.6)], [(-5, -WIDTH / 2), (105, -WIDTH / 2)])
    item = next(item for item in analyse(scene(lines, sources=[survey]))["conditions"] if item["type"] in ("reference_mismatch", "edge_displacement"))
    after = applied(lines, item)
    assert after[0].xy[:, 1] == pytest.approx(np.full(len(lines[0].xy), WIDTH / 2 + 0.6), abs=1e-3)
    assert after[1].lonlat == lines[1].lonlat


@pytest.mark.parametrize("kind, accuracy", [("imagery", None), ("reference", None), ("survey", 2.0)])
def test_uncertain_reference_never_moves_anything(kind, accuracy):
    lines = road("Elm", WIDTH, step=50)
    weak = reference([(-5, WIDTH / 2 + 0.6), (105, WIDTH / 2 + 0.6)], kind=kind, accuracy=accuracy)
    result = analyse(scene(lines, sources=[weak]))
    item = find(result, "uncertain_reference")
    assert item["strategy"] == "manual_qc" and not item["candidates"]
    assert find(result, "low_quality_reference")["strategy"] == "manual_qc"
    assert not any(candidate["valid"] for item in result["conditions"] for candidate in item["candidates"])


def test_surveyed_point_pulls_the_edge_through_it_and_fades_out():
    lines = [line("a", "plat_boc_edges", [(0, 0), (100, 0)], road="Elm")]
    item = find(analyse(scene(lines, sources=[reference(points=[(50, 0.5)])])), "reference_mismatch")
    after = applied(lines, item)[0]
    assert after.geometry.distance(Point(50, 0.5)) < 1e-3
    assert after.lonlat[0] == lines[0].lonlat[0] and after.lonlat[-1] == lines[0].lonlat[-1]
    assert after.geometry.distance(Point(20, 0)) < 1e-3


def test_correction_beyond_the_limit_is_refused():
    lines = road("Elm", WIDTH, step=20)
    survey = reference([(-5, WIDTH / 2 + 1.7), (105, WIDTH / 2 + 1.7)], [(-5, -WIDTH / 2 + 1.7), (105, -WIDTH / 2 + 1.7)])
    item = find(analyse(scene(lines, widths=VERIFIED, sources=[survey], max_displacement_m=1.524)), "paired_displacement")
    assert item["strategy"] == "manual_qc" and "limit is 1.524 m" in item["explanation"]["reason"]


def test_curved_road_keeps_its_width_when_it_moves():
    angles = np.radians(np.arange(0, 91, 5))

    def arc(radius):
        return np.column_stack((radius * np.sin(angles), 60 - radius * np.cos(angles)))

    lines = [line("l", "plat_boc_edges", arc(60 - WIDTH / 2), road="Elm"), line("r", "plat_boc_edges", arc(60 + WIDTH / 2), road="Elm"), line("c", "plat_boc_centerlines", arc(60), road="Elm")]
    survey = reference(arc(60 - WIDTH / 2 - 0.5), arc(60 + WIDTH / 2 - 0.5))
    item = find(analyse(scene(lines, widths=[("Elm", WIDTH, (42, 18))], sources=[survey])), "paired_displacement")
    after = applied(lines, item)
    assert np.abs(widths(after) - widths(lines)).max() < 0.02
    assert np.abs(np.hypot(after[2].xy[:, 0], after[2].xy[:, 1] - 60) - 59.5).max() < 0.02
