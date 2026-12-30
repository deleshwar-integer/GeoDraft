import json
from math import atan2, dist
from pathlib import Path
from xml.etree.ElementTree import fromstring

import ezdxf
import geopandas as gpd
import pytest
from pyproj import CRS, Transformer
from shapely import box
from shapely.geometry import mapping

from engine.boundary.core import BoundaryError, BoundaryZone, boundary_frame, load_boundary, parse_geojson
from engine.cad.drafting import native_geodata_definition
from engine.cad.crs import GEOD, UNITS, metric_crs, reference_circle, saved_cad_options, select_cad_crs
from engine.cad.validation import compare_controls
from tests.cad_examples import EXAMPLES, make_example


@pytest.mark.parametrize("lon,lat,epsg", [
    (-87.91, 42.43, 3435), (-80.89, 35.19, 2264), (151.21, -33.89, 32756), (6, 48, 32632),
    (35, 0, 32636), (15, 85, 5041), (15, -85, 5042),
])
def test_automatic_cad_grid_has_native_definition(lon, lat, epsg):
    area = box(lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01)
    boundary = boundary_frame([BoundaryZone(area, {})], [lon, lat])
    projection = select_cad_crs(boundary)
    metadata = projection.describe()
    assert metadata["selection"] == "automatic"
    assert metadata["selected"]["epsg"] == epsg
    assert metadata["base_point"]["longitude"] == lon
    assert metadata["base_point"]["latitude"] == lat
    assert native_geodata_definition(projection.candidate.crs)
    assert projection.unit_code == (21 if epsg in (2264, 3435) else 6)


@pytest.mark.parametrize("newline", [b"\n", b"\r\n"], ids=["lf", "crlf"])
@pytest.mark.parametrize("epsg", [2264, 3435])
def test_native_definition_survives_dxf_with_any_checkout_line_endings(monkeypatch, tmp_path, epsg, newline):
    """Git on Windows can check nc83f.xml out with CRLF. A carriage return left in the text splits a DXF line."""
    read_bytes = Path.read_bytes
    monkeypatch.setattr(Path, "read_bytes", lambda path: (
        read_bytes(path).replace(b"\r\n", b"\n").replace(b"\n", newline)
        if path.name == "nc83f.xml" else read_bytes(path)))
    definition = native_geodata_definition(CRS.from_epsg(epsg))
    drawing = ezdxf.new("R2018")
    drawing.modelspace().new_geodata().coordinate_system_definition = definition
    path = tmp_path / "drawing.dxf"
    drawing.saveas(path)
    saved = ezdxf.readfile(path).modelspace().get_geodata()
    assert saved.coordinate_system_definition == definition
    assert "\r" not in definition


def test_automatic_crs_looks_at_the_full_boundary_and_respects_manual_selection():
    base = (-87.92, 42.495)
    boundary = boundary_frame([BoundaryZone(box(-87.94, 42.49, -87.90, 42.51), {})], base)
    assert select_cad_crs(boundary).candidate.info["epsg"] == 32616
    small_boundary = boundary_frame([BoundaryZone(box(-87.94, 42.49, -87.90, 42.499), {})], base)
    assert select_cad_crs(small_boundary).candidate.info["epsg"] == 3435
    assert select_cad_crs(small_boundary, {"target_crs": "EPSG:32616"}).candidate.info["epsg"] == 32616


@pytest.fixture(scope="module", params=EXAMPLES)
def example(request, tmp_path_factory):
    folder = tmp_path_factory.mktemp(request.param)
    metadata = make_example(request.param, folder)
    return request.param, folder, metadata


def test_global_cad_coordinates_and_units(example):
    name, folder, metadata = example
    lon, lat, target, selected_unit = EXAMPLES[name]
    base = metadata["base_point"]
    assert (base["longitude"], base["latitude"]) == (lon, lat)
    assert base["source_crs"] == "EPSG:4326"
    assert metadata["selection"] == "manual"
    assert base["target_crs"] == target
    assert metadata["drawing"]["unit"] == selected_unit
    assert {"recommended", "candidates", "similarly_ranked"}.isdisjoint(metadata)
    drawing = ezdxf.readfile(folder / "da_drafting.dxf")
    model = drawing.modelspace()
    geodata = model.get_geodata()
    if target == "EPSG:3435":
        assert metadata["native_dxf_geolocation"]
        assert geodata.dxf.version == 3
        assert geodata.dxf.horizontal_units == 21
        assert tuple(geodata.dxf.reference_point) == (base["projected_x"], base["projected_y"], 0)
        assert drawing.header["$LATITUDE"] == lat
        assert drawing.header["$LONGITUDE"] == lon
        direction = geodata.dxf.north_direction
        assert drawing.header["$NORTHDIRECTION"] == pytest.approx(atan2(direction.x, direction.y))
        ns = {"cs": "http://www.osgeo.org/mapguide/coordinatesystem"}
        assert geodata.coordinate_system_definition.startswith(
            '<?xml version="1.0" encoding="UTF-16" standalone="no" ?>\n'
        )
        dictionary = fromstring(geodata.coordinate_system_definition)
        system = dictionary.find("cs:ProjectedCoordinateSystem", ns)
        assert system.get("id") == "IL83-EF"
        assert system.find("cs:Authority", ns).text == "Calculated from IL83-E by Mentor Software"
        assert system.find(".//cs:EastBoundLongitude", ns).text == "-86.5"
        assert dictionary.find("cs:Alias[@id='3435']/cs:ObjectId", ns).text == "IL83-EF"
        assert system.find(".//cs:OperationMethodId", ns).text == "Transverse Mercator"
        parameters = {item.find("cs:OperationParameterId", ns).text: float(item.find("cs:Value", ns).text)
                      for item in system.findall(".//cs:Projection/cs:ParameterValue", ns)}
        assert parameters == pytest.approx({
            "Longitude of natural origin": -88.3333333333333,
            "Latitude of false origin": 36.6666666666667,
            "Scaling factor for coord differences": 0.999975,
            "False easting": 984250,
            "False northing": 0,
        })
    elif target == "EPSG:32617":
        assert metadata["native_dxf_geolocation"]
        assert geodata.dxf.version == 3
        assert geodata.coordinate_system_definition.startswith('<?xml version="1.0" encoding="UTF-16"')
        transform, epsg = geodata.get_crs_transformation()
        assert epsg == 32617
        assert tuple(transform.transform((base["drawing_x"], base["drawing_y"], 0))) == pytest.approx(
            (base["projected_x"], base["projected_y"], 0)
        )
    else:
        assert not metadata["native_dxf_geolocation"]
        assert geodata is None
    unit = base["units"]
    assert drawing.units == UNITS[unit][0]
    assert tuple(drawing.header["$INSBASE"]) == (0, 0, 0)
    layer = drawing.layers.get("GEO_BASE_POINT")
    assert layer.is_on() and not layer.is_frozen()
    point = model.query('POINT[layer=="GEO_BASE_POINT"]').first
    circle = model.query('CIRCLE[layer=="GEO_BASE_POINT"]').first
    label = model.query('TEXT[layer=="GEO_BASE_POINT"]').first.dxf.text
    xy = base["projected_x"], base["projected_y"]
    # Recompute from the recorded pipeline, including the exact datum operation.
    transformer = Transformer.from_pipeline(metadata["transformation"]["pipeline"])
    assert dist(transformer.transform(lon, lat), xy) * UNITS[unit][1] < 1e-6
    assert tuple(point.dxf.location) == (*xy, 0)
    assert tuple(circle.dxf.center) == (*xy, 0)
    assert circle.dxf.radius * UNITS[unit][1] == pytest.approx(1)
    assert label == f"BP-001 | LAT {lat:.8f} | LON {lon:.8f}"
    assert len(model.query('LINE[layer=="GEO_BASE_POINT"]')) == 2
    assert drawing.ezdxf_metadata()["GIS_BASE_POINT_ID"] == base["id"]
    unit_label = "ftUS" if unit == "US survey foot" else "m"
    dimension = model.query('TEXT[layer=="ROAD_DIMENSIONS"]').first.dxf.text
    assert dimension.endswith(f"{6 / UNITS[unit][1]:.1f} {unit_label} wide")
    boundary = load_boundary(folder / "boundary.geojson")
    assert boundary["geo_base_point"].iloc[0]["id"] == base["id"]

    for filename, layer, n_vertices, closed in (("roads", "ROAD_CENTERLINES", 2, False),
                                                ("buildings", "BUILDINGS", 4, True)):
        entity = model.query(f'LWPOLYLINE[layer=="{layer}"]').first
        assert entity.closed == closed
        assert len(entity) == n_vertices
        item = json.loads((folder / f"{filename}.geojson").read_bytes())["features"][0]["geometry"]
        vertices = item["coordinates"]
        if closed:
            vertices = vertices[0][:-1]
        expected = [transformer.transform(*vertex) for vertex in vertices]
        for stored in entity.get_points("xy"):
            assert min(dist(stored, vertex) for vertex in expected) * UNITS[unit][1] < 1e-6
    ring = model.query('LWPOLYLINE[layer=="GEO_MEASUREMENTS"]').first
    assert ring.closed
    geodata = json.loads((folder / "reference_circle.geojson").read_bytes())
    coords = geodata["features"][0]["geometry"]["coordinates"][0]
    for x, y in coords:
        assert GEOD.inv(lon, lat, x, y)[2] == pytest.approx(50, abs=1e-6)

    validation = metadata["validation"]
    assert len(validation["controls"]) == 3
    numerical = validation["numerical_transformation"]
    assert numerical["max_round_trip_m"] <= numerical["tolerance_m"] == 0.005
    assert validation["cad_entity_coordinates"]["max_position_error_m"] <= 1e-6
    assert validation["cad_entity_coordinates"]["base_point_error_m"] <= 1e-6
    assert validation["autocad_geolocation"]["status"] == "pending_application_test"
    for baseline in validation["cad_entity_coordinates"]["baselines"]:
        assert baseline["scale_error_ppm"] == pytest.approx(0, abs=0.001)
        assert baseline["rotation_error_deg"] == pytest.approx(0, abs=1e-8)


def test_drawing_reference_and_insertion_are_independent():
    lonlat = [-73.9857, 40.7484]
    boundary = boundary_frame([BoundaryZone(box(-73.99, 40.745, -73.98, 40.75), {})], lonlat)
    options = {"target_crs": "EPSG:2263", "drawing_unit": "foot", "insertion_base": [33, 71],
               "reference": {"lonlat": [-73.984, 40.747], "drawing_xy": [700, 1500]}}
    projection = select_cad_crs(boundary, options)
    grid = projection.project(*lonlat)
    ref_grid = projection.project(*options["reference"]["lonlat"])
    delta = [(x - y) * (1200 / 3937) / 0.3048 for x, y in zip(grid, ref_grid)]
    assert projection.drawing_xy(*lonlat) == pytest.approx((700 + delta[0], 1500 + delta[1]), abs=1e-8)
    assert projection.drawing_xy(*options["reference"]["lonlat"]) == pytest.approx((700, 1500), abs=1e-8)
    assert projection.insertion_base == (33, 71)
    assert projection.unit_code == 2


def test_transformation_source_contract_and_coverage(tmp_path):
    polygon = box(500000, 3100000, 500100, 3100100)
    item = {"type": "Feature", "geometry": mapping(polygon), "properties": {}}
    with pytest.raises(BoundaryError, match="Declare the source CRS"):
        parse_geojson(json.dumps(item).encode())
    item["crs"] = {"type": "name", "properties": {"name": "EPSG:32643"}}
    source = tmp_path / "input.geojson"
    source.write_text(json.dumps(item), encoding="utf-8")
    boundary = load_boundary(source)
    assert boundary["boundary_input_crs"].iloc[0] == "EPSG:32643"
    assert boundary["base_point_source"].iloc[0] == "boundary_reference"
    assert metric_crs(boundary).to_epsg() == 32643
    with pytest.raises(BoundaryError, match="Assign the boundary source CRS"):
        select_cad_crs(gpd.GeoDataFrame(geometry=[polygon]))
    for target, code in (("EPSG:0", "invalid_target_crs"), ("EPSG:4326", "unsupported_target_crs"),
                         ("EPSG:32631", "target_outside_area")):
        with pytest.raises(BoundaryError) as error:
            select_cad_crs(boundary, {"target_crs": target, "drawing_unit": "metre"})
        assert error.value.code == code


def test_cross_zone_boundary_requires_full_coverage():
    boundary = boundary_frame([BoundaryZone(box(5.999, 47.999, 6.001, 48.001), {})])
    assert metric_crs(boundary).is_projected
    with pytest.raises(BoundaryError, match="does not cover the full boundary"):
        select_cad_crs(boundary, {"target_crs": "EPSG:32631", "drawing_unit": "metre"})
    projection = select_cad_crs(boundary, {"target_crs": "EPSG:3857", "drawing_unit": "foot"})
    assert projection.describe()["selected"]["id"] == "EPSG:3857"
    assert projection.unit_code == 2


def test_unavailable_datum_operation_is_rejected(monkeypatch):
    from types import SimpleNamespace
    from engine.cad import crs as cad_crs

    data = [-0.1276, 51.5072]
    boundary = boundary_frame([BoundaryZone(box(-0.128, 51.506, -0.127, 51.508), {})], data)
    monkeypatch.setattr(cad_crs, "TransformerGroup", lambda *args, **kwargs: SimpleNamespace(transformers=[]))
    with pytest.raises(BoundaryError) as error:
        select_cad_crs(boundary, {"target_crs": "EPSG:27700", "drawing_unit": "metre"})
    assert error.value.code == "unavailable_datum_transform"


def test_legacy_review_uses_the_saved_export_crs_and_drawing_unit(tmp_path):
    path = tmp_path / "cad_georeference.json"
    path.write_text(json.dumps({"options": {"reference_circle": True},
                                "selected": {"id": "EPSG:2264", "epsg": 2264},
                                "drawing": {"unit": "US survey foot"}}), encoding="utf-8")
    assert saved_cad_options(path) == {"target_crs": "EPSG:2264", "drawing_unit": "US survey foot",
                                       "reference_circle": True}


def test_observed_autocad_controls_report_position_scale_and_rotation(example):
    _, _, metadata = example
    controls = metadata["validation"]["controls"]
    factor = metadata["drawing"]["metres_per_unit"]
    observed = {control["id"]: [control["expected_xy"][0] + 0.2 / factor, control["expected_xy"][1]]
                for control in controls}
    report = compare_controls(controls, observed, factor)
    assert report["max_position_error_m"] == pytest.approx(0.2, abs=1e-8)
    assert all(baseline["scale_error_ppm"] == pytest.approx(0, abs=0.01) for baseline in report["baselines"])
    assert all(baseline["rotation_error_deg"] == pytest.approx(0, abs=1e-7) for baseline in report["baselines"])



def test_reference_circle_crosses_antimeridian_without_a_world_spanning_segment():
    base = (179.9999, 1.0)
    boundary = boundary_frame([BoundaryZone(box(179.9998, 0.9997, 179.99995, 1.0003), {})], base)
    circle = reference_circle(base)
    assert circle.geom_type == "MultiLineString"
    local = CRS.from_proj4("+proj=tmerc +lon_0=180 +lat_0=1 +datum=WGS84 +units=m +type=crs")
    projection = select_cad_crs(boundary, {"target_crs": local.to_wkt(), "drawing_unit": "metre",
                                          "reference_circle": True})
    center = projection.drawing_xy(*base)
    for segment in circle.geoms:
        assert segment.bounds[2] - segment.bounds[0] < 0.001
        for lon, lat in segment.coords:
            assert GEOD.inv(*base, lon, lat)[2] == pytest.approx(50, abs=0.02)
            assert dist(center, projection.drawing_xy(lon, lat)) == pytest.approx(50, abs=0.07)
