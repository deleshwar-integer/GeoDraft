"""Coordinates, settings and the checks that a candidate must pass."""
import numpy as np
import pytest
from pyproj import Geod
from shapely.geometry import box

from engine.boundary.core import BoundaryError
from engine.cad.crs import select_cad_crs
from engine.smart_drafting.edits import arc_of, displace, fillet_between, sample_arc
from engine.smart_drafting.frame import WorkFrame, drawing_frame, grid_angle
from engine.smart_drafting.model import read_lines
from engine.smart_drafting.roads import runs
from engine.smart_drafting.rules import Candidate, check, choose
from engine.smart_drafting.settings import Settings, read_settings
from tests.smart_drafting.scenes import FRAME, line, road, scene


def test_distances_in_the_work_frame_are_ground_distances():
    frame = WorkFrame((-87.907, 42.4304), 0.3)
    start, end = frame.to_lonlat([(0, 0), (1500, -900)])
    assert Geod(ellps="WGS84").inv(*start, *end)[2] == pytest.approx(np.hypot(1500, 900), abs=1e-4)
    assert frame.to_local([start, end])[1] == pytest.approx([1500, -900], abs=1e-6)


@pytest.mark.parametrize("crs, unit", [("EPSG:32616", "metre"), ("EPSG:3435", "US survey foot")])
def test_drawing_coordinates_match_the_dxf_projection(crs, unit):
    import geopandas as gpd
    area = gpd.GeoDataFrame(geometry=[box(-87.915, 42.425, -87.899, 42.435)], crs=4326)
    projection = select_cad_crs(area, {"target_crs": crs, "drawing_unit": unit})
    origin = (-87.907, 42.43)
    frame = WorkFrame(origin, grid_angle(projection, origin))
    fitted = drawing_frame(frame, projection, 1200.0)
    assert fitted["max_error_m"] < 0.0005 and fitted["unit"] == unit
    # A step along work X runs along drawing X, because both frames share their axes at the centre.
    (lon, lat), (lon2, lat2) = frame.to_lonlat([(0, 0), (10, 0)])
    (x, y), (x2, y2) = projection.drawing_xy(lon, lat), projection.drawing_xy(lon2, lat2)
    assert abs(y2 - y) < 1e-4 and (x2 - x) * projection.metres_per_unit == pytest.approx(10, rel=2e-3)


def test_settings_outside_their_range_are_refused():
    assert read_settings({"endpoint_gap_m": 1}).endpoint_gap_m == 1.0
    for bad in ({"endpoint_gap_m": 50}, {"unknown": 1}, {"endpoint_gap_m": "1"}, {"endpoint_gap_m": float("nan")}, [1]):
        with pytest.raises(BoundaryError):
            read_settings(bad)


def test_lines_with_bad_input_are_refused():
    good = {"id": "a", "layer": "plat_boc_edges", "points": [[-87.9, 42.43], [-87.91, 42.43]], "properties": {}}
    assert len(read_lines(FRAME, [good])) == 1
    for bad in ([good, good], [{**good, "layer": "roads"}], [{**good, "points": [[-87.9, 42.43]]}], [{**good, "points": [[500, 42], [-87, 42]]}], {}, [{**good, "properties": []}]):
        with pytest.raises(BoundaryError):
            read_lines(FRAME, bad)


def test_fillet_is_tangent_on_both_sides():
    made, cut = fillet_between(np.array([0.0, 0.0]), np.array([30.0, 0.0]), np.array([45.0, 26.0]), 7.5)
    centre, radius, _, _ = arc_of(np.array(made))
    assert radius == pytest.approx(7.5, abs=1e-6)
    assert (made[0] - centre) @ np.array([1.0, 0.0]) == pytest.approx(0, abs=1e-6)
    assert (made[-1] - centre) @ np.array([15.0, 26.0]) == pytest.approx(0, abs=1e-5)
    assert fillet_between(np.array([0.0, 0.0]), np.array([3.0, 0.0]), np.array([3.0, 3.0]), 7.5) is None


def test_an_arc_that_is_moved_stays_an_arc():
    arc = sample_arc((20, 10), 10, -np.pi / 2, np.pi / 2)
    item = line("a", "plat_boc_edges", [(0, 0), *arc, (30, 40)], arcs=[(1, len(arc))])
    vertices, arcs = displace(item, lambda point: np.array([0.3, -0.2]))
    assert arcs == [(1, len(arc))]
    assert np.abs(np.hypot(*(np.array(vertices[1:-1]) - (20.3, 9.8)).T) - 10).max() < 1e-6


def lone(line_id, vertices, **settings):
    """Check one candidate for a plain line."""
    item = line(line_id, "plat_boc_edges", [(0, 0), (20, 0), (40, 0), (60, 0)], road="Elm", locked=[3])
    found = scene([item], **settings)
    return check(Candidate("vertex_snap", {line_id: vertices}, ""), found.drawing, found.roads, found.settings, box(-100, -100, 100, 1))


@pytest.mark.parametrize("vertices, problem", [
    ([0, np.array([20.0, 0.5]), 2, 3], None),
    ([0, np.array([20.0, -4.0]), 2, 3], "limit is"),
    ([0, 1, 2, np.array([60.0, 0.1])], "locked vertex"),
    ([0, np.array([20.0, 1.4]), 2, 3], "DA boundary"),
    ([0, np.array([50.0, 0.5]), np.array([30.0, 0.5]), np.array([40.0, -0.5]), 3], "cross itself"),
])
def test_mandatory_rules(vertices, problem):
    result = lone("a", vertices)
    assert result.valid is (problem is None)
    assert problem is None or any(problem in text for text in result.violations)


def test_the_smallest_valid_change_wins_and_none_means_no_change():
    big, small = lone("a", [0, np.array([20.0, 0.6]), 2, 3]), lone("a", [0, np.array([20.0, 0.2]), 2, 3])
    assert choose([big, small], Settings()) is small
    assert choose([lone("a", [0, 1, 2, np.array([60.0, 0.1])])], Settings()) is None


def test_verified_width_stops_a_change_that_makes_it_worse_only():
    lines = road("Elm", 6.096, left=[(40, 60, 0.4)])
    found = scene(lines, widths=[("Elm", 6.096, (50, 0))])
    xs = lines[0].xy[:, 0]

    def attempt(amount):
        vertices = [np.array([x, 3.048 + amount]) if 40 <= x <= 60 else index for index, x in enumerate(xs)]
        return check(Candidate("align", {"Elm:left": vertices}, ""), found.drawing, found.roads, found.settings)

    assert attempt(0.0).valid and attempt(0.1).valid
    assert not attempt(0.6).valid and "verified 6.096 m" in attempt(0.6).violations[0]


def test_runs_bridge_short_gaps():
    assert runs([0, 1, 1, 0, 1, 0, 0, 1]) == [(1, 4), (7, 7)]
    assert runs([]) == [] and runs([1]) == [(0, 0)]
