import geopandas as gpd
from shapely.geometry import box, MultiPolygon
from engine.sources.parcels.display import parcel_lines


def test_crossing_parcel_edges_are_cropped_without_fake_da_edge():
    polygon=box(-1,1,2,3)
    source=gpd.GeoDataFrame({'parcel_id':['one']},geometry=[polygon],crs=4326)
    boundary=gpd.GeoDataFrame(geometry=[box(0,0,4,4)],crs=4326)
    result=parcel_lines(source,boundary)
    line=result.geometry.iloc[0]
    assert boundary.union_all().covers(line)
    assert abs(line.length-6)<1e-9
    assert line.equals(polygon.boundary.intersection(boundary.union_all()))
    assert source.geometry.iloc[0].equals(polygon)
    assert result.parcel_id.iloc[0]=='one'


def test_parcel_containing_da_does_not_draw_da_as_parcel_boundary():
    source=gpd.GeoDataFrame(geometry=[box(-1,-1,5,5)],crs=4326)
    boundary=gpd.GeoDataFrame(geometry=[box(0,0,4,4)],crs=4326)
    assert parcel_lines(source,boundary).empty


def test_disconnected_boundary_and_holes_crop_lines():
    area=box(0,0,4,4).difference(box(1,1,2,2))
    boundary=gpd.GeoDataFrame(geometry=[MultiPolygon([area,box(6,0,8,4)])],crs=4326)
    source=gpd.GeoDataFrame(geometry=[box(-1,1.5,9,3)],crs=4326)
    result=parcel_lines(source,boundary)
    assert boundary.union_all().covers(result.union_all())
    assert result.union_all().intersection(box(1.1,1.1,1.9,1.9)).is_empty


def test_clipping_existing_line_output_is_idempotent():
    source=gpd.GeoDataFrame(geometry=[box(-1,1,2,3)],crs=4326)
    boundary=gpd.GeoDataFrame(geometry=[box(0,0,4,4)],crs=4326)
    first=parcel_lines(source,boundary)
    assert parcel_lines(first,boundary).geometry.iloc[0].equals(first.geometry.iloc[0])
