"""Regression for the crossing BOC/ROW edges at a T-junction."""
from collections import defaultdict

from pyproj import Transformer
from shapely import transform
from shapely.geometry import LineString, box, mapping

from engine.plat.corners import clean_corridors
from engine.plat.run import boc_centerline_coverage


def test_t_junction_trims_each_edge_type_and_only_rounds_boc():
    crs = "EPSG:32616"
    to_geo = Transformer.from_crs(crs, 4326, always_xy=True).transform
    features = []
    x, y = 500000, 4600000
    for kind, half in (("BOC", 3), ("ROW", 6), ("EOC", 2)):
        pairs = [
            [((x - half, y - 50), (x - half, y + 50)),
             ((x + half, y - 50), (x + half, y + 50))],
            [((x - 50, y + half), (x, y + half)),
             ((x - 50, y - half), (x, y - half))],
        ]
        for index, edges in enumerate(pairs):
            for side, edge in zip(("left", "right"), edges):
                geometry = transform(LineString(edge), to_geo, interleaved=False)
                features.append({"geometry": mapping(geometry), "properties": {
                    "feature": kind, "level": "0", "corridor_id": index, "side": side,
                }})
    boundary = transform(box(x - 70, y - 70, x + 70, y + 70), to_geo, interleaved=False)
    cleaned, arcs, endpoints = clean_corridors(features, crs, boundary)
    by_type = defaultdict(list)
    for feature, line in cleaned:
        by_type[feature["properties"]["feature"]].append(line)
    for lines in by_type.values():
        assert all(not a.crosses(b) for index, a in enumerate(lines) for b in lines[index + 1:])
    assert sorted(arc["kind"] for arc in arcs) == ["Corner", "Corner", "Road end", "Road end", "Road end"]
    assert len(endpoints) == 2 * len(arcs)

    axes = [
        LineString([(x, y - 50), (x, y + 50)]),
        LineString([(x - 50, y), (x, y)]),
    ]
    refs = [{"corridor_id": i, "road": str(i), "reference": "test",
             "geometry": transform(axis, to_geo, interleaved=False)}
            for i, axis in enumerate(axes)]
    through, branch = [row["geometry"] for row in boc_centerline_coverage(refs, cleaned, crs)]
    assert abs(through.length - 100) < .01
    assert abs(branch.coords[-1][0] - (x - 3)) < .01
