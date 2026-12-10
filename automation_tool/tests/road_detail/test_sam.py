import numpy as np
from pyproj import Transformer
import pytest
from shapely.geometry import LineString

rasterio = pytest.importorskip("rasterio")
from rasterio.transform import from_origin

from engine.road_detail.sam_poc import write_mask
from engine.road_detail.sam_segment import segment_roads


def test_prompted_mask_returns_to_the_native_grid(tmp_path):
    affine = from_origin(1000, 2000, .25, .25)
    rgb = np.full((3, 80, 120), 120, dtype=np.uint8)
    valid = np.ones((80, 120), dtype=bool)
    valid[:, :4] = False
    road = LineString([(1003, 1990), (1027, 1990)])
    transformer = Transformer.from_crs(32617, 32617, always_xy=True)

    class TestPredictor:
        def set_image(self, image):
            self.shape = image.shape[:2]

        def predict(self, *, point_coords, point_labels, multimask_output):
            assert point_coords.shape == (5, 2)
            assert (point_labels == 1).all()
            assert not multimask_output
            mask = np.zeros(self.shape, dtype=bool)
            x, y = np.median(point_coords, axis=0).round().astype(int)
            mask[y-3:y+4, x-42:x+43] = True
            return mask[None], None, None

    mask = segment_roads(rgb, valid, affine, transformer, [(road, 6)], TestPredictor())
    assert mask[40, 60] and not mask[30, 60]
    assert not mask[:, :4].any()
    path = tmp_path / "mask.tif"
    write_mask(path, mask, valid, affine, 32617)
    with rasterio.open(path) as data:
        assert data.crs.to_epsg() == 32617 and data.transform == affine
        assert data.nodata == 255
        assert data.read(1)[40, 60] == 1
        assert data.read(1)[40, 0] == 255


def test_sam_review_writes_optional_artifacts_without_editing_cad(tmp_path, monkeypatch):
    import json
    from contextlib import nullcontext
    from types import SimpleNamespace

    import geopandas as gpd
    from shapely.geometry import box

    from engine.road_detail import __main__ as detail

    source = tmp_path / "phase-one"
    source.mkdir()
    destination = tmp_path / "review"
    destination.mkdir()
    x, y = 500000, 3900000
    crs = 32617

    def write_geo(folder, name, geometry, **properties):
        frame = gpd.GeoDataFrame([properties], geometry=[geometry], crs=crs)
        frame.to_crs(4326).to_file(folder / name, driver="GeoJSON")

    write_geo(source, "boundary.geojson", box(x+5, y+5, x+25, y+25))
    for name, d in (("road_centerlines", 0), ("road_left_edges", 3), ("road_right_edges", -3)):
        write_geo(source, f"{name}.geojson", LineString([(x+5, y+15+d), (x+25, y+15+d)]),
                  road_id="test-road", width_m=6)
    (source / "da_drafting.dxf").write_bytes(b"baseline")
    imagery = tmp_path / "image.tif"
    with rasterio.open(imagery, "w", driver="GTiff", width=150, height=150, count=3,
                       dtype="uint8", crs=crs, transform=from_origin(x, y+30, .2, .2)) as image:
        image.write(np.full((3, 150, 150), 128, dtype=np.uint8))

    monkeypatch.setattr(detail, "load_predictor", lambda *_: (None, nullcontext))
    def road_mask(rgb, valid, *args):
        mask = np.zeros(valid.shape, dtype=bool)
        mask[valid.shape[0]//2-15:valid.shape[0]//2+15] = 1
        return mask
    monkeypatch.setattr(detail, "segment_roads", road_mask)

    args = SimpleNamespace(run=source, extent=None, search_m=2, max_gsd_m=.35, imagery_file=imagery,
                           imagery_date=None, sam2_checkpoint=tmp_path/"fake.pt", sam2_config="test",
                           device="cpu", approved_evidence=None)
    detail.run(args, destination)
    assert (source / "da_drafting.dxf").read_bytes() == b"baseline"
    assert (destination / "road_surface_mask.tif").is_file()
    assert (destination / "imagery_metadata.json").is_file()
    report = json.loads((destination / "road_refinement_report.json").read_text())
    assert report["method"] == "sam2_road_surface_mask" and report["candidate_sections"] > 0
    for name in ("refined_road_edges.geojson", "refinement_coverage.geojson"):
        assert json.loads((destination / name).read_text())["features"] == []


def test_connected_junction_has_no_lines_across_the_pavement():
    from rasterio.features import rasterize
    from shapely import union_all
    from shapely.geometry import box, Point
    from engine.road_detail.contours import pavement_boundaries

    main = LineString([(0, 12), (40, 12)])
    branch = LineString([(20, 12), (20, 40)])
    pavement = union_all([main.buffer(3), branch.buffer(3)]).buffer(2).buffer(-2)
    # Simulate a parked object hole inside the junction. It is not a curb.
    pavement = pavement.difference(Point(20, 12).buffer(.5))
    affine = from_origin(0, 40, .2, .2)
    valid = np.ones((200, 200), dtype=bool)
    mask = rasterize([pavement], out_shape=valid.shape, transform=affine).astype(bool)
    baseline = [
        {"road_id": "main", "side": "left", "geometry": LineString([(0, 15), (40, 15)])},
        {"road_id": "main", "side": "right", "geometry": LineString([(0, 9), (40, 9)])},
        {"road_id": "branch", "side": "left", "geometry": LineString([(17, 12), (17, 40)])},
        {"road_id": "branch", "side": "right", "geometry": LineString([(23, 12), (23, 40)])},
    ]
    identity = Transformer.from_crs(32617, 32617, always_xy=True)
    candidates = list(pavement_boundaries(mask, valid, affine, identity, box(0,0,40,40),
                                          [(main,6),(branch,6)], baseline, [.2,.2]))
    assert candidates
    assert any(set(tags["road_ids"]) == {"main", "branch"} for _, tags in candidates)
    edges = union_all([line for line, _ in candidates])
    assert edges.distance(Point(20, 12)) > 2.5
    assert edges.distance(Point(17, 16)) < .35
    assert all(line.is_simple for line, _ in candidates)
    withheld = list(pavement_boundaries(mask, valid, affine, identity, box(0,0,40,40),
                                        [(main,6),(branch,6)], baseline, [.2,.2],
                                        unresolved_nodes=[Point(20, 12)]))
    assert withheld
    assert all(line.distance(Point(20, 12)) >= 3.99 for line, _ in withheld)


def test_joint_prompts_require_connected_approaches_and_exclude_parking():
    from engine.road_detail.junctions import connected_prediction, junction_windows

    main = LineString([(0, 16), (16, 16), (32, 16)])
    branch = LineString([(16, 16), (16, 32)])
    [(node, arms, corridor, positive, negative)] = list(junction_windows([(main, 6), (branch, 6)]))
    assert len(arms) == 3 and len(positive) == 7 and negative
    assert positive[0].equals(node)
    assert all(corridor.covers(point) for point in positive)
    assert not list(junction_windows([(LineString([(0,0),(16,16),(32,16)]), 6)]))

    predicted = np.zeros((35, 35), dtype=bool)
    predicted[14:19, 2:31] = True
    predicted[16:31, 14:19] = True
    inside = np.ones_like(predicted)
    valid = np.ones_like(predicted)
    pos = np.array([[5, 16], [16, 16], [25, 16], [16, 25]])
    neg = np.array([[23, 25]])
    result = connected_prediction(predicted, inside, valid, pos, neg)
    assert result is not None and not result[25, 23]
    disconnected = predicted.copy()
    disconnected[20, :] = False
    assert connected_prediction(disconnected, inside, valid, pos, neg) is None
    leaked = predicted.copy()
    leaked[25, 23] = True
    assert connected_prediction(leaked, inside, valid, pos, neg) is None
    # Pavement continuing outside a crop's local guide does not count as junction leakage.
    inside[:, :10] = False
    extended = predicted.copy()
    extended[2:18, :4] = True
    evaluation = np.zeros_like(predicted)
    evaluation[:, 10:] = True
    inside[16, 5] = True
    inside[14:19, 5:10] = True
    assert connected_prediction(extended, inside, valid, pos, neg, evaluation=evaluation) is not None


def test_circular_fit_is_bounded_by_visible_evidence():
    from shapely.geometry import Point
    from engine.road_detail.contours import fit_supported_arc, smooth_junction_returns

    theta = np.linspace(0, np.pi / 2, 34)
    curve = LineString(np.c_[5*np.cos(theta), 5*np.sin(theta)].round(1))
    fitted = fit_supported_arc(curve, .15)
    assert fitted is not None
    assert fitted.coords[0] == curve.coords[0] and fitted.coords[-1] == curve.coords[-1]
    assert fitted.hausdorff_distance(curve) < .15
    corner = LineString([(5, 0), (0, 0), (0, 5)])
    assert fit_supported_arc(corner, .15) is None
    assert smooth_junction_returns(curve, [Point(80, 80)], .15) == (curve, 0)
