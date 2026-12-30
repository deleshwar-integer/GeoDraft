import math

import geopandas as gpd
import pytest
from pyproj import Transformer
from shapely import transform
from shapely.affinity import rotate
from shapely.geometry import LineString, Point, box, mapping, shape

from engine.plat.parcel_shift import shift_corridors_to_parcels

CRS = 32616
X, Y = 500000, 4700000
TO_GEO = Transformer.from_crs(CRS, 4326, always_xy=True).transform
TO_GRID = Transformer.from_crs(4326, CRS, always_xy=True).transform


def geo(geometry):
    return transform(geometry, TO_GEO, interleaved=False)


def grid(geometry):
    return transform(geometry, TO_GRID, interleaved=False)


def corridor():
    """A 200 m road along x: ROW 20 m wide, BOC 10 m wide, with one ROW and one BOC width dimension."""
    estimates = [
        {"type": "Feature", "geometry": mapping(geo(LineString([(X, Y + off), (X + 200, Y + off)]))),
         "properties": {"feature": kind, "road": "A", "side": side, "status": "auto_preview"}}
        for kind, half in (("ROW", 10), ("BOC", 5)) for side, off in (("left", half), ("right", -half))
    ]
    centers = [{"road": "A", "geometry": geo(LineString([(X, Y), (X + 200, Y)]))}]
    dimensions = [{"road": "A", "edge_type": kind, "width_m": 2 * half, "width": 2 * half, "input_unit": "m",
                   "geometry": geo(LineString([(X + 100, Y - half), (X + 100, Y + half)]))}
                  for kind, half in (("ROW", 10), ("BOC", 5))]
    points = [{"type": "Feature", "geometry": mapping(geo(Point(X + 100, Y))),
               "properties": {"feature": "boc_midpoint", "road": "A"}}]
    return estimates, centers, dimensions, points


def parcels(polygons):
    return gpd.GeoDataFrame({"parcel_id": [str(i) for i in range(len(polygons))]},
                            geometry=[geo(p) for p in polygons], crs=4326)


def lots(north, south, turn=0.0):
    """40 m wide lots whose road-facing edges sit at y = north and y = south, optionally turned about the road centre."""
    polygons = [box(X + x, Y + north, X + x + 40, Y + north + 35) for x in range(0, 200, 40)]
    polygons += [box(X + x, Y + south - 35, X + x + 40, Y + south) for x in range(0, 200, 40)]
    return parcels([rotate(p, turn, origin=(X + 100, Y)) for p in polygons])


def row_gap(estimates, source):
    frontage = source.to_crs(CRS).boundary.union_all()
    rows = [grid(shape(f["geometry"])) for f in estimates if f["properties"]["feature"] == "ROW"]
    return max(max(frontage.distance(line.interpolate(t, normalized=True)) for t in (.1, .3, .5, .7, .9))
               for line in rows)


def test_whole_corridor_moves_onto_parcel_frontage_and_keeps_its_widths():
    estimates, centers, dimensions, points = corridor()
    source = lots(11.5, -8.5)  # parcels say the corridor sits 1.5 m further north
    report = shift_corridors_to_parcels(estimates, centers, dimensions, points, source, CRS)
    assert report["roads"]["A"]["status"] == "shifted"
    assert row_gap(estimates, source) < .05
    boc = [grid(shape(f["geometry"])) for f in estimates if f["properties"]["feature"] == "BOC"]
    assert boc[0].distance(boc[1]) == pytest.approx(10, abs=.01)
    assert grid(shape(points[0]["geometry"])).y == pytest.approx(Y + 1.5, abs=.05)
    assert grid(centers[0]["geometry"]).coords[0][1] == pytest.approx(Y + 1.5, abs=.05)
    for row in dimensions:
        assert grid(row["geometry"]).length == pytest.approx(row["width_m"], abs=.01)
        assert row["width"] == row["width_m"]  # the imported measurement is untouched


def test_a_turned_corridor_is_rotated_onto_the_frontage_without_changing_widths():
    estimates, centers, dimensions, points = corridor()
    source = lots(10.8, -9.2, turn=.4)
    report = shift_corridors_to_parcels(estimates, centers, dimensions, points, source, CRS)
    assert report["roads"]["A"]["status"] == "shifted"
    assert abs(report["roads"]["A"]["rotation_deg"]) == pytest.approx(.4, abs=.05)
    assert row_gap(estimates, source) < .05
    row = [grid(shape(f["geometry"])) for f in estimates if f["properties"]["feature"] == "ROW"]
    assert row[0].distance(row[1]) == pytest.approx(20, abs=.01)
    assert all(line.length == pytest.approx(200, abs=.01) for line in row)


def test_corridor_stays_put_without_parcels_or_when_the_move_would_be_too_large():
    for source in (None, lots(17, -3)):  # no parcels; parcels 7 m away (past the search and the maximum)
        estimates, centers, dimensions, points = corridor()
        before = [shape(f["geometry"]).wkb for f in estimates]
        report = shift_corridors_to_parcels(estimates, centers, dimensions, points, source, CRS)
        assert [shape(f["geometry"]).wkb for f in estimates] == before
        assert report.get("shifted_roads", 0) == 0


def test_corridor_already_on_frontage_is_left_alone():
    estimates, centers, dimensions, points = corridor()
    before = [shape(f["geometry"]).wkb for f in estimates]
    report = shift_corridors_to_parcels(estimates, centers, dimensions, points, lots(10, -10), CRS)
    assert report["roads"]["A"]["status"] == "unchanged"
    assert [shape(f["geometry"]).wkb for f in estimates] == before
