"""Stage 2 fixture controls check both observed curbs and preserve unrelated layers."""
from math import cos, radians, sin

import numpy as np
import pytest
from pyproj import Transformer
from shapely import transform
from shapely.geometry import LineString, Point, mapping, shape

from engine.boc.alignment import align_boc_geometry, fit_alignment


def test_boc_fit_places_both_curbs_at_reviewed_stations():
    origin = np.array([500000.0, 4600000.0])
    direction = np.array([cos(radians(5)), sin(radians(5))])
    normal = np.array([-direction[1], direction[0]])
    patched = [origin + [0, 2], origin + [0, 2] + direction*20]
    axis = LineString([origin + [-35, 0], origin + [35, 0]])
    edges = [LineString([origin + [-35, offset], origin + [35, offset]]) for offset in (-3, 3)]
    pick = [[(p - half*normal).tolist(), (p + half*normal).tolist()]
            for p, half in zip(patched, [4, 5])]
    geo = Transformer.from_crs(32616, 4326, always_xy=True).transform
    grid = Transformer.from_crs(4326, 32616, always_xy=True).transform
    adjustment = fit_alignment([axis], edges, [[list(geo(*p)) for p in pair] for pair in pick], grid)
    assert adjustment.describe()["observed_widths_m"] == pytest.approx([8, 10], abs=.001)
    revised = [adjustment.apply(edge) for edge in edges]
    for pair in pick:
        assert all(edge.distance(Point(point)) < .001 for edge, point in zip(revised, pair))
    assert all(adjustment.apply(axis).distance(Point(point)) < .001 for point in patched)
    with pytest.raises(ValueError, match="Both modeled BOC sides"):
        fit_alignment([axis], edges[:1], [[list(geo(*p)) for p in pair] for pair in pick], grid)


def test_boc_update_leaves_row_and_eoc_geometry_unchanged():
    x, y = 500000, 4600000
    geo = Transformer.from_crs(32616, 4326, always_xy=True).transform
    grid = Transformer.from_crs(4326, 32616, always_xy=True).transform

    def line(offset):
        return transform(LineString([(x-40, y+offset), (x+40, y+offset)]), geo, interleaved=False)

    features = [{"geometry": mapping(line(offset)), "properties": {"road": "Test", "feature": kind}}
                for kind, offsets in (("BOC", [-3, 3]), ("ROW", [-6, 6]), ("EOC", [-2, 2]))
                for offset in offsets]
    unchanged = [feature["geometry"] for feature in features[2:]]
    centers = [{"road": "Test", "geometry": line(0)}]
    control = {"Test": [[list(geo(x+station, y+offset)) for offset in (-2, 6)]
                        for station in (-20, 20)]}
    qc = align_boc_geometry(features, centers, [], [], "EPSG:32616", control)
    assert qc["Test"]["center_shift_m"] == pytest.approx(2, abs=.001)
    assert unchanged == [feature["geometry"] for feature in features[2:]]
    for feature, offset in zip(features, (-2, 6)):
        assert feature["properties"]["status"] == "engineer_aligned_boc"
        assert transform(shape(feature["geometry"]), grid, interleaved=False).distance(
            Point(x, y+offset)) < .001
