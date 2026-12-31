import geopandas as gpd
from shapely.geometry import LineString, box
from engine.sources.parcels.frontage import align_frontages


def test_only_parallel_frontage_is_replaced_and_row_is_unchanged():
    crs=32616
    original=LineString([(500000,4700001),(500010,4700001),(500010,4700020),(500000,4700020)])
    parcels=gpd.GeoDataFrame({'parcel_id':['one'],'length_m':[58]},geometry=[original],crs=crs).to_crs(4326)
    row=gpd.GeoDataFrame(geometry=[LineString([(499990,4700000),(500020,4700000)])],crs=crs)
    parcel_before=parcels.geometry.iloc[0].wkb
    before=row.geometry.iloc[0].wkb
    boundary=gpd.GeoDataFrame(geometry=[box(499980,4699990,500030,4700030)],crs=crs).to_crs(4326)
    result,report=align_frontages(parcels,row,boundary)
    assert report['aligned_frontages']==1
    assert row.geometry.iloc[0].wkb==before
    assert result.length_m.iloc[0]==58
    assert result.to_crs(crs).geometry.iloc[0].intersection(row.geometry.iloc[0]).length < .001
    assert result.to_crs(crs).geometry.iloc[0].distance(row.geometry.iloc[0]) < .03
    assert boundary.union_all().buffer(1e-9).covers(result.union_all())
    assert parcels.geometry.iloc[0].wkb==parcel_before


def test_no_row_retains_originals():
    parcels=gpd.GeoDataFrame(geometry=[LineString([(0,0),(1,1)])],crs=4326)
    result,report=align_frontages(parcels,None,gpd.GeoDataFrame(geometry=[box(-1,-1,2,2)],crs=4326))
    assert result.geometry.iloc[0].equals(parcels.geometry.iloc[0])
    assert report['status']=='unavailable'


def test_distant_frontage_is_not_forced_to_row():
    parcels=gpd.GeoDataFrame(geometry=[LineString([(500000,4700010),(500010,4700010)])],crs=32616).to_crs(4326)
    row=gpd.GeoDataFrame(geometry=[LineString([(500000,4700000),(500010,4700000)])],crs=32616)
    boundary=gpd.GeoDataFrame(geometry=[box(499990,4699990,500020,4700020)],crs=32616).to_crs(4326)
    result,report=align_frontages(parcels,row,boundary)
    assert report['aligned_frontages']==0


def test_bulging_frontage_and_small_stubs_are_removed_but_sides_and_rear_remain():
    from shapely.geometry import Polygon
    x,y=500000,4700000
    coords=[(0,5),(10,5),(10,7),(14,11),(20,13),(26,11),(30,7),(30,5),(40,5),(40,40),(0,40),(0,5)]
    polygon=Polygon([(x+a,y+b) for a,b in coords])
    source=gpd.GeoDataFrame({'parcel_id':['one']},geometry=[polygon],crs=32616)
    parcels=gpd.GeoDataFrame({'parcel_id':['one'],'length_m':[999]},geometry=[polygon.boundary],crs=32616).to_crs(4326)
    row=gpd.GeoDataFrame(geometry=[LineString([(x-20,y+5),(x+60,y+5)])],crs=32616)
    roads=gpd.GeoDataFrame(geometry=[LineString([(x-20,y),(x+60,y)])],crs=32616)
    boundary=gpd.GeoDataFrame(geometry=[box(x-30,y-10,x+70,y+50)],crs=32616).to_crs(4326)
    result,report=align_frontages(parcels,row,boundary,source_parcels=source,road_centerlines=roads)
    geometry=result.to_crs(32616).union_all()
    assert geometry.intersection(box(x+9,y+5.1,x+31,y+14)).length < .01
    assert geometry.intersection(LineString([(x,y+40),(x+40,y+40)]).buffer(.01)).length > 39
    assert geometry.distance(row.union_all())<.03
    assert geometry.intersection(row.union_all()).length<.001
    assert result.length_m.iloc[0]==999
    assert source.geometry.iloc[0].equals(polygon)
    assert report['removed_frontage_segments']>0


def test_side_edges_stop_at_row_instead_of_extending_into_road():
    from shapely.geometry import Polygon
    x,y=500000,4700000
    polygon=box(x,y+2,x+40,y+40)
    source=gpd.GeoDataFrame({'parcel_id':['one']},geometry=[polygon],crs=32616)
    parcels=gpd.GeoDataFrame({'parcel_id':['one']},geometry=[polygon.boundary],crs=32616).to_crs(4326)
    row=gpd.GeoDataFrame(geometry=[LineString([(x-20,y+5),(x+60,y+5)])],crs=32616)
    roads=gpd.GeoDataFrame(geometry=[LineString([(x-20,y),(x+60,y)])],crs=32616)
    boundary=gpd.GeoDataFrame(geometry=[box(x-30,y-10,x+70,y+50)],crs=32616).to_crs(4326)
    result,report=align_frontages(parcels,row,boundary,source_parcels=source,road_centerlines=roads)
    geometry=result.to_crs(32616).union_all()
    assert geometry.bounds[1]>=y+5-.001
    assert geometry.intersection(row.union_all()).length<.001
    assert report['trimmed_roadside_segments']>0


def test_only_frontage_feature_can_be_removed_completely():
    parcels=gpd.GeoDataFrame(geometry=[LineString([(500000,4700001),(500010,4700001)])],crs=32616).to_crs(4326)
    row=gpd.GeoDataFrame(geometry=[LineString([(499990,4700000),(500020,4700000)])],crs=32616)
    boundary=gpd.GeoDataFrame(geometry=[box(499980,4699990,500030,4700030)],crs=32616).to_crs(4326)
    result,report=align_frontages(parcels,row,boundary)
    assert result.empty and report['removed_frontage_segments']==1


def test_row_outline_is_built_once_for_all_parcels(monkeypatch):
    # Building it for every edge made the export of a large drawing take longer than the workbench waits.
    from shapely.geometry.base import BaseGeometry
    build, built = BaseGeometry.buffer, []
    def counted(self, distance, *args, **kwargs):
        if distance == .015: built.append(self)
        return build(self, distance, *args, **kwargs)
    monkeypatch.setattr(BaseGeometry, 'buffer', counted)
    sides=[LineString([(500000+10*n,4700002),(500000+10*n,4700030)]) for n in range(20)]
    parcels=gpd.GeoDataFrame({'parcel_id':[str(n) for n in range(20)]},geometry=sides,crs=32616).to_crs(4326)
    row=gpd.GeoDataFrame(geometry=[LineString([(499990,4700000),(500210,4700000)])],crs=32616)
    boundary=gpd.GeoDataFrame(geometry=[box(499980,4699990,500220,4700040)],crs=32616).to_crs(4326)
    result,_=align_frontages(parcels,row,boundary)
    assert len(result)==20
    assert len(built)==1
