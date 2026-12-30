"""Each condition on geometry where the answer is known, with a near neighbour that must stay quiet."""
import numpy as np
import pytest
from shapely.geometry import LineString

from engine.smart_drafting.analysis import analyse
from engine.smart_drafting.edits import sample_arc
from tests.smart_drafting.scenes import line, local, road, scene

EDGE = "plat_boc_edges"


def only(result, kind):
    found = [item for item in result["conditions"] if item["type"] == kind]
    assert len(found) == 1, result["summary"]["by_type"]
    return found[0]


def chosen(item):
    return next(candidate for candidate in item["candidates"] if candidate["chosen"])


def moved_line(item, line_id):
    change = next(change for change in chosen(item)["changes"] if change["line_id"] == line_id)
    return change["points"]


def test_clean_road_has_no_findings():
    assert analyse(scene(road("Elm", 6.096, step=50), widths=[("Elm", 6.096, (50, 0))]))["conditions"] == []


def test_open_ends_of_one_road_are_joined():
    a, b = line("a", EDGE, [(0, 0), (50, 0)], road="Elm"), line("b", EDGE, [(50.4, 0.3), (100, 0.3)], road="Elm")
    item = only(analyse(scene([a, b])), "disconnected_endpoint")
    assert item["measurements"]["gap_m"] == pytest.approx(0.5, abs=1e-4)
    assert item["strategy"] == "endpoint_snap" and item["severity"] == "high"
    assert moved_line(item, "a")[0] == list(a.lonlat[0])
    assert moved_line(item, "a")[-1] == pytest.approx(list(b.lonlat[0]), abs=1e-10)


def test_close_ends_of_unrelated_roads_stay_apart():
    a, b = line("a", EDGE, [(0, 0), (50, 0)], road="Elm"), line("b", EDGE, [(50.4, 0.3), (100, 0.3)], road="Oak")
    item = only(analyse(scene([a, b])), "disconnected_endpoint")
    assert item["strategy"] == "manual_qc" and not item["candidates"]
    assert "close is not enough" in item["explanation"]["reason"]
    joined = only(analyse(scene([a, b], meets=[("Elm", "Oak")])), "disconnected_endpoint")
    assert joined["strategy"] == "endpoint_snap"


def test_bridge_never_joins_the_road_below():
    a = line("a", "road_left_edges", [(0, 0), (50, 0)], road_id="1", bridge="yes")
    b = line("b", "road_left_edges", [(50.2, 0), (100, 0)], road_id="1")
    assert analyse(scene([a, b]))["conditions"] == []


def test_curb_and_right_of_way_never_join():
    a, b = line("a", EDGE, [(0, 0), (50, 0)], road="Elm"), line("b", "plat_row_edges", [(50.2, 0), (100, 0)], road="Elm")
    assert analyse(scene([a, b]))["conditions"] == []


def test_end_beside_a_line_is_moved_onto_it():
    a, b = line("a", EDGE, [(0, -40), (0, -0.4)], road="Elm"), line("b", EDGE, [(-50, 0), (50, 0)], road="Elm")
    item = only(analyse(scene([a, b])), "near_miss")
    assert item["strategy"] in ("vertex_to_segment", "extend")
    assert local(moved_line(item, "a"))[-1] == pytest.approx([0, 0], abs=1e-6)


def test_overshoot_is_trimmed_at_the_crossing():
    a, b = line("a", EDGE, [(0, -40), (0, 2)], road="Elm"), line("b", EDGE, [(-50, 0), (50, 0)], road="Elm")
    item = only(analyse(scene([a, b])), "overshoot")
    assert item["measurements"]["overshoot_m"] == pytest.approx(2, abs=1e-4)
    assert item["strategy"] == "trim"
    assert local(moved_line(item, "a"))[-1] == pytest.approx([0, 0], abs=1e-6)
    # Cutting along the line is no sideways move, so the displacement limit does not stop it.
    assert chosen(item)["metrics"]["max_displacement_m"] == 0 and chosen(item)["metrics"]["end_move_m"] == pytest.approx(2, abs=1e-3)


def test_undershoot_is_extended_in_its_own_direction():
    a, b = line("a", EDGE, [(-10, -40), (-1, -2.2)], road="Elm"), line("b", EDGE, [(-50, 0), (50, 0)], road="Elm")
    item = only(analyse(scene([a, b])), "undershoot")
    end = local(moved_line(item, "a"))[-1]
    assert item["strategy"] == "extend" and end[1] == pytest.approx(0, abs=1e-6)
    assert end[0] == pytest.approx(-1 + 2.2 * 9 / 37.8, abs=1e-4)


def test_line_clipped_at_the_da_boundary_is_not_an_open_end():
    from shapely.geometry import box
    a, b = line("a", EDGE, [(0, 0), (50, 0)], road="Elm"), line("b", EDGE, [(50, 0.5), (0, 0.5)], road="Elm")
    assert analyse(scene([a, b], boundary=box(0, -50, 50, 50)))["conditions"] == []


def test_repeated_vertex_goes_and_the_rest_is_untouched():
    a = line("a", EDGE, [(0, 0), (20, 5), (20.001, 5), (40, 0)], road="Elm")
    item = only(analyse(scene([a])), "duplicate_vertex")
    assert item["automatic"] and moved_line(item, "a") == [list(a.lonlat[index]) for index in (0, 1, 3)]


def test_copy_of_a_line_is_removed_and_the_longer_one_stays():
    a, b = line("a", EDGE, [(0, 0), (30, 0)], road="Elm"), line("b", EDGE, [(0, 0), (60, 0)], road="Elm")
    item = only(analyse(scene([a, b])), "duplicate_segment")
    assert chosen(item)["changes"] == [{"line_id": "a", "remove": True}]


def test_straight_line_loses_vertices_but_keeps_locked_and_joined_ones():
    xy = [(x, 0) for x in range(0, 101, 10)]
    a, b = line("a", EDGE, xy, road="Elm", locked=[3]), line("b", EDGE, [(60, 0), (60, 30)], road="Elm")
    item = only(analyse(scene([a, b])), "redundant_vertices")
    assert moved_line(item, "a") == [list(a.lonlat[index]) for index in (0, 3, 6, 10)]


def test_single_stray_vertex_moves_back_alone():
    xy = [(0, 0), (20, 0), (40, 0.6), (60, 0), (80, 0)]
    a = line("a", EDGE, xy, road="Elm")
    item = only(analyse(scene([a])), "vertex_outlier")
    assert item["strategy"] == "vertex_snap" and item["measurements"]["offset_m"] == pytest.approx(0.6, abs=1e-3)
    points = moved_line(item, "a")
    assert [points[index] for index in (0, 1, 3, 4)] == [list(a.lonlat[index]) for index in (0, 1, 3, 4)]
    assert local(points)[2] == pytest.approx([40, 0], abs=1e-6)


def test_locked_stray_vertex_is_left_for_the_engineer():
    a = line("a", EDGE, [(0, 0), (20, 0), (40, 0.6), (60, 0), (80, 0)], road="Elm", locked=[2])
    item = only(analyse(scene([a])), "vertex_outlier")
    assert item["strategy"] == "manual_qc" and "locked vertex" in item["explanation"]["reason"]


def test_neighbouring_stray_vertices_each_move_their_own_distance():
    a = line("a", EDGE, [(0, 0), (20, 0), (30, 0.5), (40, 0.9), (50, 0.4), (60, 0), (80, 0)], road="Elm")
    item = only(analyse(scene([a])), "vertex_cluster")
    assert item["strategy"] == "weighted_deformation"
    assert np.abs(local(moved_line(item, "a"))[:, 1]).max() < 1e-6


def test_real_bend_is_not_a_stray_vertex():
    a = line("a", EDGE, [(0, 0), (30, 0), (60, 5), (90, 15), (120, 30)], road="Elm")
    assert "vertex_outlier" not in analyse(scene([a]))["summary"]["by_type"]


def test_road_that_jogs_moves_as_one_and_keeps_its_width():
    xs, jog = [0, 20, 40, 60, 80], np.array([0, 0, 0.6, 0, 0])
    lines = [line("centre", "plat_boc_centerlines", np.column_stack((xs, jog)), road="Elm"),
             line("left", EDGE, np.column_stack((xs, jog + 3.048)), road="Elm"), line("right", EDGE, np.column_stack((xs, jog - 3.048)), road="Elm")]
    item = only(analyse(scene(lines, widths=[("Elm", 6.096, (10, 0))])), "vertex_outlier")
    assert item["strategy"] == "paired_correction" and {change["line_id"] for change in chosen(item)["changes"]} == {"centre", "left", "right"}
    assert chosen(item)["metrics"]["width_change_m"] < 0.01


def test_coarse_curve_gets_vertices_on_the_curve():
    angles = np.radians(np.arange(0, 91, 15))
    a = line("a", EDGE, np.column_stack((40 * np.sin(angles), 40 - 40 * np.cos(angles))), road="Elm")
    item = only(analyse(scene([a])), "coarse_curve")
    points = moved_line(item, "a")
    assert all(list(point) in points for point in a.lonlat)
    added = np.array([point for point in local(points) if np.hypot(*(a.xy - point).T).min() > 0.01])
    inner = added[(added[:, 0] > 11) & (added[:, 1] < 29)]
    assert len(inner) and np.abs(np.hypot(inner[:, 0], inner[:, 1] - 40) - 40).max() < 0.02


def test_corner_takes_the_radius_of_the_measured_curve_beside_it():
    corner = line("a", EDGE, [(0, 0), (40, 0), (40, 40)], road="Elm")
    arc = line("arc", "plat_corner_arcs", sample_arc((60, 10), 6.1, 0, 1.5), kind="Corner")
    item = only(analyse(scene([corner, arc])), "sharp_corner")
    made = chosen(item)
    assert item["strategy"] == "fillet" and made["parameters"]["radius_m"] == pytest.approx(6.1, abs=1e-3)
    points = local(made["changes"][0]["points"])
    samples = local(made["changes"][0]["arcs"][0])
    assert np.abs(np.hypot(*(samples - (40 - 6.1, 6.1)).T) - 6.1).max() < 1e-5
    # Tangent at both ends: the arc starts and ends exactly one radius from the corner.
    assert samples[0] == pytest.approx([40 - 6.1, 0], abs=1e-5) and samples[-1] == pytest.approx([40, 6.1], abs=1e-5)
    assert points[0] == pytest.approx([0, 0], abs=1e-6) and points[-1] == pytest.approx([40, 40], abs=1e-6)


@pytest.mark.parametrize("kind, place", [("Corner", (400, 10)), ("Road end", (60, 10))])
def test_corner_without_fitting_evidence_gets_no_standard_radius(kind, place):
    corner = line("a", EDGE, [(0, 0), (40, 0), (40, 40)], road="Elm")
    arc = line("arc", "plat_corner_arcs", sample_arc(place, 6.1, 0, 1.5), kind=kind)
    item = only(analyse(scene([corner, arc])), "sharp_corner")
    assert item["strategy"] == "manual_qc" and not item["candidates"]


def test_small_loop_is_removed_and_a_large_one_is_reported():
    small = line("a", EDGE, [(0, 0), (20, 0), (20.5, 0.5), (20, 0.5), (20.4, -0.6), (40, -0.6)], road="Elm")
    item = only(analyse(scene([small])), "self_intersection")
    assert item["strategy"] == "trim" and LineString(local(moved_line(item, "a"))).is_simple
    large = line("a", EDGE, [(0, 0), (40, 0), (40, 30), (20, 30), (20, -30)], road="Elm")
    item = only(analyse(scene([large])), "self_intersection")
    assert item["strategy"] == "manual_qc"


def test_edges_of_one_road_that_cross_need_a_decision():
    left, right = line("l", EDGE, [(0, 3), (100, -3)], road="Elm"), line("r", EDGE, [(0, -3), (100, 3)], road="Elm")
    centre = line("c", "plat_boc_centerlines", [(0, 0), (100, 0)], road="Elm")
    assert only(analyse(scene([left, right, centre])), "invalid_topology")["strategy"] == "manual_qc"


def test_arc_that_misses_its_tangent_is_rebuilt_smoothly():
    arc = sample_arc((30, 10), 10, -np.pi / 2, np.pi / 2)
    turned = [(30 + np.cos(0.08) * (x - 30) - np.sin(0.08) * y, np.sin(0.08) * (x - 30) + np.cos(0.08) * y) for x, y in arc]
    a = line("a", EDGE, [(0, 0), *turned, (40, 60)], road="Elm", arcs=[(1, len(turned))])
    item = only(analyse(scene([a])), "curve_discontinuity")
    assert item["strategy"] == "tangency" and item["measurements"]["angle_deg"] > 2
    fixed = line("a", EDGE, local(chosen(item)["changes"][0]["points"]), road="Elm", arcs=[(1, len(chosen(item)["changes"][0]["points"]) - 2)])
    assert "curve_discontinuity" not in analyse(scene([fixed]))["summary"]["by_type"]


def test_findings_are_the_same_every_time_and_keep_their_ids():
    lines = [*road("Elm", 6.096, left=[(30, 60, 0.4)]), line("a", EDGE, [(0, 50), (50, 50)], road="Oak"), line("b", EDGE, [(50.4, 50), (100, 50)], road="Oak")]
    first, second = (analyse(scene(order, widths=[("Elm", 6.096, (50, 0))])) for order in (lines, lines))
    assert first == second
    assert {item["id"] for item in first["conditions"]} == {item["id"] for item in analyse(scene(lines[::-1], widths=[("Elm", 6.096, (50, 0))]))["conditions"]}
