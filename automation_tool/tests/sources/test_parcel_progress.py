import json
from threading import Event, Thread
from time import monotonic, sleep
from http.server import ThreadingHTTPServer

import geopandas as gpd
import pytest
import requests
from shapely.geometry import box, mapping

from app import parcel_previews
from app.handler import Handler
from engine.sources.parcels import service
from engine.sources.parcels.arcgis import ParcelError


def boundary():
    return gpd.GeoDataFrame(geometry=[box(-87.92,42.42,-87.90,42.44)],crs=4326)


def test_preview_http_exposes_live_events_before_completion(monkeypatch):
    entered, release = Event(), Event()
    monkeypatch.setattr(parcel_previews,'query_boundary',lambda *a:boundary())
    def collect(area, options, progress):
        progress({'sequence':1,'timestamp':'2026-12-15T00:00:00+00:00','status':'running','source':'Example Public GIS','source_url':'https://example.gov/parcel','message':'Downloading parcel outlines.'})
        entered.set()
        assert release.wait(5)
        return gpd.GeoDataFrame(geometry=[],crs=4326), {'status':'empty','parcel_count':0}
    monkeypatch.setattr(parcel_previews,'collect_parcels',collect)
    server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
    thread=Thread(target=server.serve_forever,daemon=True)
    thread.start()
    url='http://127.0.0.1:'+str(server.server_port)
    try:
        reply=requests.post(url+'/api/parcels/preview/start',json={},timeout=3)
        assert reply.status_code==202
        assert entered.wait(3)
        key=reply.json()['id']
        state=requests.get(url+'/api/parcels/previews/'+key,timeout=3).json()
        assert state['status']=='running' and state['result'] is None
        assert state['events'][-1]['source']=='Example Public GIS'
        assert state['events'][-1]['message']=='Downloading parcel outlines.'
        release.set()
        deadline=monotonic()+3
        while monotonic()<deadline:
            state=requests.get(url+'/api/parcels/previews/'+key,timeout=3).json()
            if state['status']!='running':break
            sleep(.01)
        assert state['status']=='success'
        assert state['events'][-1]['source']=='Example Public GIS'
        assert state['result']['report']['status']=='empty'
        assert requests.get(url+'/api/parcels/previews/'+'a'*32,timeout=3).status_code==404
    finally:
        release.set()
        server.shutdown()
        server.server_close()
        thread.join(timeout=3)


def test_failed_source_is_logged_before_successful_fallback(monkeypatch):
    area=boundary()
    monkeypatch.setattr(service,'counties_for',lambda *a, **k:[{'geoid':'17097','state':'17','name':'Lake County','area':area.union_all()}])
    attempts=[]
    def fetch(source,*args,**kwargs):
        attempts.append(source['id'])
        if len(attempts)==1:raise ParcelError('Parcel service returned HTTP 403.')
        row={'type':'Feature','geometry':mapping(box(-87.915,42.425,-87.905,42.435)), 'properties':{'parcel_id':'123','source':source['name']}}
        kwargs['progress']('Downloading parcel outlines 1-1 of 1.')
        return [row], {'source':source['name'],'status':'success','parcel_count':1}
    monkeypatch.setattr(service,'fetch_source',fetch)
    events=[]
    frame,report=service.collect_parcels(area,{'enabled':True,'mode':'public'},progress=events.append)
    assert len(frame)==1 and len(attempts)==2
    unavailable=next(i for i,event in enumerate(events) if event['status']=='error')
    success=next(i for i,event in enumerate(events) if event['status']=='success')
    assert unavailable<success
    assert '403' in events[unavailable]['message']
    assert events[unavailable]['source_url'].startswith('https://')
    assert report['events']==events
    assert events[-1]['status']=='success'


def test_no_public_coverage_is_explicit_and_does_not_call_regrid(monkeypatch):
    monkeypatch.setattr(service,'counties_for',lambda area, **kwargs:[{'geoid':'99999','state':'99','name':'Unsupported County','area':area}])
    monkeypatch.setattr(service,'fetch_parcels',lambda *a,**k:pytest.fail('Fallback was not selected'))
    _,report=service.collect_parcels(boundary(),{'enabled':True,'mode':'auto'})
    messages=' '.join(event['message'] for event in report['events'])
    assert 'No registered public parcel source' in messages
    assert 'Regrid fallback is disabled' in messages
    assert report['events'][-1]['status']=='warning'


def test_unexpected_background_errors_are_redacted(monkeypatch):
    monkeypatch.setattr(parcel_previews,'query_boundary',lambda *a:(_ for _ in ()).throw(RuntimeError('secret API key')))
    jobs=parcel_previews.PreviewJobs()
    key=jobs.start({})
    deadline=monotonic()+2
    while monotonic()<deadline:
        state=jobs.status(key)
        if state['status']!='running':break
        sleep(.01)
    assert state['status']=='failure'
    assert 'secret' not in json.dumps(state)
    assert state['events'][-1]['status']=='error'


def test_concurrent_previews_are_bounded(monkeypatch):
    entered,release=Event(),Event()
    monkeypatch.setattr(parcel_previews,'query_boundary',lambda *a:boundary())
    def collect(*args,**kwargs):
        entered.set()
        assert release.wait(5)
        return gpd.GeoDataFrame(geometry=[],crs=4326), {'status':'empty','parcel_count':0}
    monkeypatch.setattr(parcel_previews,'collect_parcels',collect)
    jobs=parcel_previews.PreviewJobs()
    try:
        jobs.start({})
        assert entered.wait(2)
        jobs.start({})
        with pytest.raises(ParcelError,match='Two parcel previews'):
            jobs.start({})
    finally:release.set()


def test_county_lookup_failure_is_unavailable_not_unsupported(monkeypatch):
    monkeypatch.setattr(service,'counties_for',lambda area, **kwargs:(_ for _ in ()).throw(ParcelError('County service is unreachable.')))
    _,report=service.collect_parcels(boundary(),{'enabled':True,'mode':'public'})
    assert report['status']=='unavailable'
    assert any(event['status']=='error' and event['source']=='US Census TIGERweb' for event in report['events'])
