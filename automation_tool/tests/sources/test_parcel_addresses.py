import json
import geopandas as gpd
import pytest
from shapely.geometry import box, Point

from engine.sources.parcels.address import property_address
from engine.sources.parcels.display import parcel_lines
from engine.sources.parcels import arcgis, service
from tests.sources.test_public_parcels import mock_queries, source


@pytest.mark.parametrize('address,expected',[
    ('123 MAIN ST','123'),('12-34 QUEENS BLVD','12-34'),('W1234 COUNTY ROAD A','W1234'),
    ('123 1/2 MAIN ST','123 1/2'),('PO BOX 123',''),('VACANT',''),(None,''),
])
def test_house_numbers_are_not_parcel_ids(address,expected):
    assert property_address(address)['house_number']==expected


def test_explicit_source_number_and_numeric_types():
    result=property_address('123A MAIN ST','123A')
    assert result['house_number']=='123A'
    assert result['house_number_source']=='source_field'
    assert property_address('123 MAIN ST',123.0)['house_number']=='123'
    assert property_address(None)['address_status']=='unavailable'
    assert property_address(None,'0')['house_number']==''


def test_regrid_house_number_is_retained(monkeypatch):
    from engine.sources import regrid
    from types import SimpleNamespace
    original={'type':'Feature','geometry':__import__('shapely').geometry.mapping(box(-87.92,42.42,-87.90,42.44)),
              'properties':{'fields':{'address':'123A MAIN ST','saddno':'123A','parcelnumb':'TAX-999'}}}
    monkeypatch.setattr(regrid.requests,'post',lambda *a,**k:SimpleNamespace(status_code=200,json=lambda:{'parcels':{'type':'FeatureCollection','features':[original]}}))
    boundary=gpd.GeoDataFrame(geometry=[box(-87.92,42.42,-87.90,42.44)],crs=4326)
    frame,_=regrid.fetch_parcels(boundary,'test-secret')
    assert frame.house_number.iloc[0]=='123A'
    assert frame.parcel_number.iloc[0]=='TAX-999'


def test_clipped_labels_are_inside_the_parcel_and_da():
    original=box(-1,1,2,3)
    frame=gpd.GeoDataFrame({'address':['123 Main St'],'parcel_number':['TAX-999']},geometry=[original],crs=4326)
    boundary=gpd.GeoDataFrame(geometry=[box(0,0,4,4)],crs=4326)
    clipped=parcel_lines(frame,boundary)
    anchor=Point(clipped.label_lon.iloc[0],clipped.label_lat.iloc[0])
    assert original.contains(anchor) and boundary.union_all().contains(anchor)
    assert clipped.house_number.iloc[0]=='123'
    assert parcel_lines(clipped,boundary).house_number_source.iloc[0]=='parsed_site_address'
    assert boundary.union_all().covers(clipped.union_all())


def test_registry_uses_site_address_instead_of_owner_mailing():
    registry=json.loads(service.REGISTRY.read_text(encoding='utf-8'))
    vt=next(s for s in registry if s['id']=='vt-state')
    assert vt['address_fields']==['E911ADDR']
    lake=next(s for s in registry if s['id']=='il-lake-hosted')
    assert lake['address_fields']==['situs_addr_line_1_First']
    assert lake['id_fields'][0]=='PIN'


def test_house_numbers_reach_cad_export(monkeypatch,tmp_path):
    import ezdxf
    from shapely.geometry import mapping
    from tests.pipeline.test_stage_a_extraction import test_existing_cli_and_disconnected_zones_are_extracted_offline
    upload={'type':'FeatureCollection','features':[{'type':'Feature','geometry':mapping(box(77.216,28.631,77.217,28.632)),
             'properties':{'address':'123 Example Road','parcel_number':'TAX-999'}}]}
    original=service.save_run_parcels
    monkeypatch.setattr(service,'save_run_parcels',lambda staging,boundary,report,options=None:original(staging,boundary,report,{'parcels':{'enabled':True,'mode':'upload','upload':upload}}))
    test_existing_cli_and_disconnected_zones_are_extracted_offline(monkeypatch,tmp_path,False)
    output=tmp_path/'results'
    drawing=ezdxf.readfile(output/'da_drafting.dxf')
    labels=list(drawing.modelspace().query('TEXT[layer=="PARCEL_ADDRESS_LABELS"]'))
    assert len(labels)==1 and labels[0].dxf.text=='123'
    document=json.loads((output/'parcels.geojson').read_text(encoding='utf-8'))
    assert document['features'][0]['properties']['address']=='123 Example Road'
    assert document['features'][0]['properties']['parcel_number']=='TAX-999'
    assert '123' in (output/'preview.html').read_text(encoding='utf-8')


def test_manual_export_preserves_house_number_labels(monkeypatch,tmp_path):
    from engine.cad.manual_draft import build_manual_draft
    from tests.cad.test_manual_draft import read_dxf
    test_house_numbers_reach_cad_export(monkeypatch,tmp_path)
    edited=json.loads((tmp_path/'results'/'road_centerlines.geojson').read_text(encoding='utf-8'))
    dxf,_,_=build_manual_draft(tmp_path/'results',{'road_centerlines':edited})
    labels=list(read_dxf(dxf).modelspace().query('TEXT[layer=="PARCEL_ADDRESS_LABELS"]'))
    assert len(labels)==1 and labels[0].dxf.text=='123'
