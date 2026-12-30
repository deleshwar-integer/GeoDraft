import json
from types import SimpleNamespace

import geopandas as gpd
import pytest
from shapely.geometry import box, mapping, shape

from engine.sources.parcels import arcgis, service
from engine.sources.parcels.arcgis import ParcelError


@pytest.fixture
def boundary():
    return gpd.GeoDataFrame(geometry=[box(-87.92, 42.42, -87.90, 42.44)], crs=4326)


def feature(polygon=None, oid=1):
    return {"type": "Feature", "geometry": mapping(polygon if polygon is not None else box(-87.93, 42.43, -87.91, 42.45)),
            "properties": {"OBJECTID": oid, "PIN": str(oid), "source": "County GIS", "parcel_id": str(oid)}}


def source():
    return {"id": "test", "name": "County GIS", "url": "https://example.gov/MapServer/0", "id_fields": ["PIN"], "publisher": "County GIS"}


def mock_queries(monkeypatch, ids, *, omit=False):
    calls = []
    def request(url, params, **kwargs):
        calls.append(params)
        if not url.endswith('/query'):
            return {"geometryType": "esriGeometryPolygon", "supportedQueryFormats": "JSON, geoJSON", "maxRecordCount": 2,
                    "fields": [{"name": "OBJECTID", "type": "esriFieldTypeOID"}, {"name": "PIN", "type": "esriFieldTypeString"}]}
        if params.get('returnIdsOnly'):
            return {"objectIds": ids}
        batch = [int(value) for value in params['objectIds'].split(',')]
        return {"type": "FeatureCollection", "features": [] if omit else [feature(oid=i) for i in batch]}
    monkeypatch.setattr(arcgis, 'request_json', request)
    return calls


def test_batch_queries_preserve_outlines_and_use_cache(monkeypatch, boundary, tmp_path):
    calls = mock_queries(monkeypatch, [3, 2, 1])
    area = boundary.union_all()
    rows, report = arcgis.fetch_source(source(), area, 10, cache_dir=tmp_path)
    assert len(rows) == 3
    assert report['status'] == 'success'
    assert len(calls) == 4  # metadata, ID query, two batches
    assert shape(rows[0]['geometry']).equals(box(-87.93, 42.43, -87.91, 42.45))
    before = len(calls)
    cached, result = arcgis.fetch_source(source(), area, 10, cache_dir=tmp_path)
    assert cached == json.loads(json.dumps(rows)) and result['cached']
    assert len(calls) == before
    assert rows[0]['properties']['attribution'] == 'County GIS'


def test_record_cap_is_partial(monkeypatch, boundary, tmp_path):
    mock_queries(monkeypatch, [1, 2, 3])
    rows, report = arcgis.fetch_source(source(), boundary.union_all(), 2, cache_dir=tmp_path)
    assert len(rows) == 2 and report['status'] == 'partial'
    assert not list(tmp_path.glob('*.json'))


def test_missing_geometry_batch_cannot_claim_complete(monkeypatch, boundary, tmp_path):
    mock_queries(monkeypatch, [1], omit=True)
    rows, report = arcgis.fetch_source(source(), boundary.union_all(), 10, cache_dir=tmp_path)
    assert rows == [] and report['status'] == 'partial'


def test_geojson_error_document_is_rejected(monkeypatch):
    monkeypatch.setattr(arcgis.requests, 'get', lambda *a, **k: SimpleNamespace(status_code=200, json=lambda: {'error': {'code': 403, 'message': 'private details'}}))
    with pytest.raises(ParcelError, match='403') as error:
        arcgis.request_json('https://example.gov', {})
    assert 'private details' not in str(error.value)


def county(boundary, geoid='17097', state='17'):
    return {'geoid': geoid, 'state': state, 'name': 'Example County', 'area': boundary.union_all()}


def test_public_selection_and_no_regrid_by_default(monkeypatch, boundary):
    monkeypatch.setattr(service, 'counties_for', lambda area, **kwargs: [county(boundary)])
    monkeypatch.setattr(service, 'fetch_source', lambda *a, **k: ([feature()], {'source': 'County GIS', 'status': 'success', 'parcel_count': 1}))
    monkeypatch.setattr(service, 'fetch_parcels', lambda *a, **k: pytest.fail('Regrid must remain opt-in'))
    frame, report = service.collect_parcels(boundary, {'enabled': True, 'mode': 'auto'})
    assert len(frame) == 1 and report['status'] == 'success'


def test_disabled_never_looks_up_counties(monkeypatch, boundary):
    monkeypatch.setattr(service, 'counties_for', lambda *a: pytest.fail('Disabled must not access network'))
    frame, report = service.collect_parcels(boundary, {'enabled': False})
    assert frame.empty and report['status'] == 'disabled'


def test_unsupported_county_is_explicit(monkeypatch, boundary):
    monkeypatch.setattr(service, 'counties_for', lambda area, **kwargs: [county(boundary, '99999', '99')])
    monkeypatch.setattr(service, 'fetch_parcels', lambda *a, **k: pytest.fail('Not opted in'))
    frame, report = service.collect_parcels(boundary, {'enabled': True})
    assert frame.empty and report['status'] == 'unsupported'
    assert report['counties'][0]['status'] == 'unsupported'


def test_county_failure_does_not_discard_other_county(monkeypatch, boundary):
    monkeypatch.setattr(service, 'counties_for', lambda area, **kwargs: [county(boundary), county(boundary, '99999', '99')])
    monkeypatch.setattr(service, 'fetch_source', lambda *a, **k: ([feature()], {'source': 'County GIS', 'status': 'success', 'parcel_count': 1}))
    frame, report = service.collect_parcels(boundary, {'enabled': True})
    assert len(frame) == 1 and report['status'] == 'partial'
    assert report['issues']


def test_shared_parcel_is_deduplicated_across_counties(monkeypatch, boundary):
    monkeypatch.setattr(service, 'counties_for', lambda area, **kwargs: [county(boundary, '55001', '55'), county(boundary, '55003', '55')])
    monkeypatch.setattr(service, 'fetch_source', lambda *a, **k: ([feature()], {'source': 'County GIS', 'status': 'success', 'parcel_count': 1}))
    frame, report = service.collect_parcels(boundary, {'enabled': True})
    assert len(frame) == 1 and report['status'] == 'success'


def test_explicit_regrid_fallback_for_unsupported_county(monkeypatch, boundary):
    monkeypatch.setattr(service, 'counties_for', lambda area, **kwargs: [county(boundary, '99999', '99')])
    monkeypatch.setattr(service, 'settings', lambda: {'REGRID_API_KEY': 'secret'})
    monkeypatch.setattr(service, 'fetch_parcels', lambda *a, **k: (gpd.GeoDataFrame.from_features([feature()], crs=4326), {'source':'Regrid', 'status':'success','parcel_count':1}))
    frame, report = service.collect_parcels(boundary, {'enabled': True, 'allow_regrid': True})
    assert len(frame) == 1 and report['sources'][0]['source'] == 'Regrid'
    assert 'secret' not in json.dumps(report)


def test_uploaded_geometry_is_preserved_and_filtered(boundary):
    original = feature()
    outside = feature(box(-80, 40, -79, 41), 2)
    frame, report = service.collect_parcels(boundary, {'enabled':True, 'mode':'upload', 'upload':{'type':'FeatureCollection','features':[original,outside]}})
    assert len(frame) == 1 and report['status'] == 'success'
    assert frame.geometry.iloc[0].equals(shape(original['geometry']))


def test_invalid_upload_does_not_succeed(boundary):
    bad = {'type':'FeatureCollection','features':[{'type':'Feature','geometry':{'type':'Point','coordinates':[-87.91,42.43]}}]}
    with pytest.raises(ParcelError):
        service.collect_parcels(boundary, {'enabled':True,'mode':'upload','upload':bad})


def test_base_point_radius_uses_metres():
    boundary = service.query_boundary(base_point=[-87.91,42.43], radius_m=500)
    metric = boundary.to_crs(boundary.estimate_utm_crs())
    assert 990 < metric.total_bounds[2] - metric.total_bounds[0] < 1010


@pytest.mark.parametrize('radius', [0, 6000, float('nan'), '500'])
def test_invalid_radius_is_rejected(radius):
    with pytest.raises(ParcelError):
        service.query_boundary(base_point=[-87.91,42.43], radius_m=radius)


def test_full_pipeline_public_parcels_reach_cad_and_review(monkeypatch, tmp_path):
    import ezdxf
    from tests.pipeline.test_stage_a_extraction import test_existing_cli_and_disconnected_zones_are_extracted_offline
    from engine.pipeline.review import review_run
    original = service.save_run_parcels
    upload = {'type':'FeatureCollection','features':[feature(box(77.216,28.631,77.217,28.632))]}
    monkeypatch.setattr(service, 'save_run_parcels', lambda staging,boundary,report,options=None: original(staging,boundary,report,{'parcels':{'enabled':True,'mode':'upload','upload':upload}}))
    test_existing_cli_and_disconnected_zones_are_extracted_offline(monkeypatch,tmp_path,False)
    output = tmp_path/'results'
    assert len(ezdxf.readfile(output/'da_drafting.dxf').modelspace().query('LWPOLYLINE[layer=="PARCEL_BOUNDARIES"]')) == 1
    report = json.loads((output/'report.json').read_text())
    assert report['parcels']['parcel_count'] == 1
    review = tmp_path/'public_review'
    review.mkdir()
    review_run(output,review,None,None,{})
    assert json.loads((output/'parcels.geojson').read_text()) == json.loads((review/'parcels.geojson').read_text())
    assert len(ezdxf.readfile(review/'da_drafting.dxf').modelspace().query('LWPOLYLINE[layer=="PARCEL_BOUNDARIES"]')) == 1
