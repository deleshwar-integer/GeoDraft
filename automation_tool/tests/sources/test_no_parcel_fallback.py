import json
import pytest
from engine.sources.parcels import service,frontage
from engine.sources.regrid import RegridError
from engine.sources.parcels.arcgis import ParcelError
from tests.plat.test_plat_run import test_plat_source_is_exported_through_the_combined_run as run_combined


@pytest.mark.parametrize('failure',['empty','error'])
@pytest.mark.parametrize('road_source',['osm','overture'])
def test_missing_parcels_preserves_normal_geometry_and_measurements(monkeypatch,tmp_path,failure,road_source):
    original=service.save_run_parcels
    # Baseline with parcel retrieval disabled, using the normal existing road/plat workflow.
    monkeypatch.setattr(service,'save_run_parcels',lambda staging,boundary,report,options=None:original(
        staging,boundary,report,{**(options or {}),'parcels':{'enabled':False,'mode':'public'}}))
    baseline=tmp_path/'baseline';baseline.mkdir()
    run_combined(monkeypatch,baseline,road_source)
    calls=[]
    def regrid(*args,**kwargs):
        calls.append('regrid')
        if failure=='error':raise RegridError('Regrid returned HTTP 403.')
        return service.empty_frame(),{'source':'Regrid','status':'empty','parcel_count':0,'returned_count':0}
    def counties(area, **kwargs):return [{'geoid':'17097','state':'17','name':'Lake County','area':area}]
    def public(source,*args,**kwargs):
        calls.append('public')
        if failure=='error':raise ParcelError('Public source unavailable.')
        return [],{'source':source['name'],'status':'empty','parcel_count':0}
    monkeypatch.setattr(service,'fetch_parcels',regrid)
    monkeypatch.setattr(service,'counties_for',counties)
    monkeypatch.setattr(service,'fetch_source',public)
    monkeypatch.setattr(frontage,'align_frontages',lambda *a,**k:pytest.fail('No parcel edges: alignment must be skipped'))
    monkeypatch.setattr(service,'save_run_parcels',lambda staging,boundary,report,options=None:original(
        staging,boundary,report,{**(options or {}),'parcels':{'enabled':True,'mode':'auto','allow_regrid':True}}))
    failed=tmp_path/'no_parcels';failed.mkdir()
    run_combined(monkeypatch,failed,road_source)
    assert calls[0]=='regrid' and 'public' in calls
    first,second=baseline/'extracted',failed/'extracted'
    for name in ['plat_row_edges.geojson','plat_boc_edges.geojson','plat_eoc_edges.geojson',
                 'plat_width_dimensions.geojson','road_measurements.json']:
        expected=json.loads((first/name).read_text());actual=json.loads((second/name).read_text())
        if name=='road_measurements.json':
            expected.get('source_coverage',{}).pop('parcels',None)
            actual.get('source_coverage',{}).pop('parcels',None)
        assert expected==actual,name
    report=json.loads((second/'report.json').read_text())
    assert report['status']=='success'
    assert report['parcels']['normal_drawing_fallback'] is True
    assert report['parcel_row_alignment']['status']=='normal_without_parcels'
    assert json.loads((second/'parcels.geojson').read_text())['features']==[]
