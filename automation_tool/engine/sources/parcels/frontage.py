"""Suppress parcel frontage where ROW is drawn independently; retain original source evidence."""
import math
import geopandas as gpd
from shapely.geometry import LineString, MultiLineString, Point
from shapely.ops import nearest_points, split, unary_union


def _lines(g):
    if g.is_empty: return []
    if g.geom_type in {"LineString", "LinearRing"}: return [LineString(g.coords)]
    if g.geom_type in {"MultiLineString", "GeometryCollection"}:
        return [line for part in g.geoms for line in _lines(part)]
    return []


def align_frontages(parcels, row, boundary, tolerance_m=2.0, *, source_parcels=None, road_centerlines=None):
    report = {"status": "unavailable", "aligned_frontages": 0, "removed_frontage_segments": 0,
              "trimmed_roadside_segments": 0, "tolerance_m": tolerance_m, "frontage_search_m": 50.0,
              "note": "Derived frontage suppression. ROW is drawn separately. Original ROW, parcel evidence and measurements unchanged."}
    if parcels.empty or row is None or row.empty:
        report["reason"] = "No parcel or ROW geometry available; original parcel lines retained."
        return parcels.copy(), report
    crs = boundary.estimate_utm_crs()
    area = boundary.to_crs(crs).union_all()
    targets = [part for g in row.to_crs(crs).geometry for part in _lines(g) if part.length > .01]
    if not targets:
        report["reason"] = "No usable ROW lines; original parcel lines retained."
        return parcels.copy(), report
    row_union = unary_union(targets)
    row_outline = row_union.buffer(.015)  # Slow to build on a large drawing, and the same for every parcel edge.
    roads = (unary_union(road_centerlines.to_crs(crs).geometry) if road_centerlines is not None and not road_centerlines.empty else None)
    originals = {}
    if source_parcels is not None:
        for index, record in source_parcels.to_crs(crs).iterrows():
            if record.geometry.geom_type in {"Polygon", "MultiPolygon"}:
                originals[str(record.get("parcel_id", index))] = record.geometry
    def parallel_near(edge):
        a,b = edge.coords[0],edge.coords[-1]
        for target in targets:
            samples = [edge.interpolate(t, normalized=True) for t in (0,.25,.5,.75,1)]
            if max(p.distance(target) for p in samples) > tolerance_m: continue
            x,y = target.interpolate(target.project(samples[0])),target.interpolate(target.project(samples[-1]))
            if x.distance(y)<.01: continue
            cosine=abs(((b[0]-a[0])*(y.x-x.x)+(b[1]-a[1])*(y.y-x.y))/(edge.length*x.distance(y)))
            if cosine >= math.cos(math.radians(15)): return True
        return False
    def facing_road(edge, interior):
        if roads is None or interior is None: return False
        mid=edge.interpolate(.5,normalized=True)
        if mid.distance(row_union)>50: return False
        destination=nearest_points(mid,roads)[1]
        if destination.distance(mid)<.01: return False
        a,b=edge.coords[0],edge.coords[-1]
        cosine=abs(((b[0]-a[0])*(destination.x-mid.x)+(b[1]-a[1])*(destination.y-mid.y))/(edge.length*mid.distance(destination)))
        if cosine > .95: return False  # Keep side edges running toward the street.
        ray=LineString([mid,destination])
        return ray.intersection(interior).length < .05
    def roadside(part):
        if roads is None: return False
        mid=part.interpolate(.5,normalized=True)
        nearest=nearest_points(mid,row_union)[1]
        return mid.distance(row_union)<50 and mid.distance(roads)+.03 < nearest.distance(roads)
    rows=[]
    for index, record in parcels.to_crs(crs).iterrows():
        polygon=originals.get(str(record.get("parcel_id",index)))
        interior=polygon.buffer(-.03) if polygon is not None else None
        kept=[]; removed_ends=set(); removed=0
        for line in _lines(record.geometry):
            for a,b in zip(line.coords,list(line.coords)[1:]):
                edge=LineString([a,b])
                if edge.length<.001: continue
                if facing_road(edge,interior) or ((interior is None or roads is None) and parallel_near(edge)):
                    removed_ends.update([tuple(a),tuple(b)])
                    removed+=1
                    continue
                # Split at ROW before classifying road-side portions, so side boundaries stop at ROW.
                pieces=_lines(split(edge,row_union)) if edge.crosses(row_union) else [edge]
                for part in pieces:
                    if roadside(part):
                        report["trimmed_roadside_segments"]+=1
                    else: kept.append(part)
        output=[]
        for part in kept:
            coords=list(part.coords)
            if tuple(coords[0]) in removed_ends and tuple(coords[-1]) in removed_ends and part.length <= max(4.0,tolerance_m*2):
                report["trimmed_roadside_segments"]+=1
                continue
            for end,neighbor in [(0,1),(-1,-2)]:
                point=Point(coords[end])
                if tuple(coords[end]) not in removed_ends or point.distance(row_union)>50: continue
                dx=coords[end][0]-coords[neighbor][0];dy=coords[end][1]-coords[neighbor][1]
                length=math.hypot(dx,dy)
                if length<.001:continue
                extension=LineString([coords[neighbor],(point.x+dx/length*50,point.y+dy/length*50)])
                crossing=extension.intersection(row_union)
                candidates=([crossing] if crossing.geom_type=='Point' else list(crossing.geoms) if crossing.geom_type=='MultiPoint' else [])
                candidates=[p for p in candidates if p.distance(point)<=50]
                if candidates:
                    target=min(candidates,key=lambda p:p.distance(point))
                    coords[end]=(target.x,target.y)
            adjusted=LineString(coords).difference(row_outline).intersection(area)
            output.extend(_lines(adjusted))
        report["removed_frontage_segments"]+=removed
        report["aligned_frontages"]+=int(removed>0)
        if output:
            item=record.to_dict()
            item['geometry']=output[0] if len(output)==1 else MultiLineString(output)
            item['alignment_status']='ROW-aligned drafting preview: parcel frontage suppressed; ROW drawn separately' if removed else 'Original parcel side/rear edges with road-side trimming'
            rows.append(item)
    report['status']='review_required' if report['removed_frontage_segments'] or report['trimmed_roadside_segments'] else 'no_clear_match'
    return (gpd.GeoDataFrame(rows,crs=crs).to_crs(4326) if rows else gpd.GeoDataFrame(geometry=[],crs=4326)),report
