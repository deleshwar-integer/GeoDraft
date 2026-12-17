import {describe,it,expect} from 'vitest';
import type {FeatureCollection} from 'geojson';
import {addLine,emptyDocument} from './document-ops';
import {resolveRowFieldReference,referenceGap} from './row-field-reference';
function fixture(unit='us-ft') {
  const boc=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[[-87,42],[-87.001,42]],manual:false,
    properties:{road:'West Sheryl Lynn Drive',field_fids:'13,8',input_unit:unit}});
  const data:FeatureCollection={type:'FeatureCollection',features:[8,13].map(fid=>({type:'Feature',geometry:{type:'Point',coordinates:[-87,42]},
    properties:{road:'WEST SHERYL LYNN DRIVE',fid,unit,row_width:60,boc_width:24}}))};
  return {...boc,data};
}
describe('authoritative GPKG ROW gap',()=>{
  it('uses recorded 60/24 ftUS widths, matches road and IDs, and converts survey feet exactly',()=>{
    const {doc,id,data}=fixture();const result=resolveRowFieldReference(doc,id,data,'/runs/run/plat_field_points.geojson');
    expect(result.error).toBe('');expect(result.reference?.stations.map(s=>s.fid)).toEqual([13,8]);
    const gap=referenceGap(result.reference!)!;
    expect(gap.native).toBe(18);expect(gap.unit).toBe('ftUS');
    expect(gap.metres).toBeCloseTo(18*1200/3937,12);
    expect(gap.feet).toBeCloseTo(18.000036000072,10);
  });
  it.each(['ft','m'])('retains %s units without inferring them from drawing scale',unit=>{
    const {doc,id,data}=fixture(unit);const result=resolveRowFieldReference(doc,id,data,'/field.geojson');
    expect(result.error).toBe('');const gap=referenceGap(result.reference!)!;
    expect(gap.native).toBe(18);expect(gap.metres).toBeCloseTo(unit==='m'?18:18*0.3048,10);
  });
  it('blocks missing stations and a nearby different road rather than guessing',()=>{
    const {doc,id,data}=fixture();data.features[0].properties!.road='Another Road';
    expect(resolveRowFieldReference(doc,id,data,'/field.geojson').error).toContain('station 8');
    expect(resolveRowFieldReference(doc,id,{...data,features:[]},'/field.geojson').reference).toBeNull();
  });
  it('blocks varying station gaps and missing widths',()=>{
    const {doc,id,data}=fixture();data.features[0].properties!.row_width=62;
    expect(resolveRowFieldReference(doc,id,data,'/field.geojson').error).toContain('varies');
    data.features[0].properties!.row_width=null;
    expect(resolveRowFieldReference(doc,id,data,'/field.geojson').reference).toBeNull();
  });
  it('rejects duplicate IDs, unknown units, and missing source provenance',()=>{
    const {doc,id,data}=fixture();data.features.push(data.features[0]);
    expect(resolveRowFieldReference(doc,id,data,'/field.geojson').error).toContain('ambiguous');
    data.features.pop();data.features[0].properties!.unit='unknown';
    expect(resolveRowFieldReference(doc,id,data,'/field.geojson').error).toContain('unknown');
    const missing={...doc,lines:{...doc.lines,[id]:{...doc.lines[id],properties:{road:'West Sheryl Lynn Drive'}}}};
    expect(resolveRowFieldReference(missing,id,data,'/field.geojson').error).toContain('station IDs');
  });
});

describe('fitted corner survey provenance',()=>{
  function corner(road='West Sheryl Lynn Drive') {
    const base=fixture();
    const other=addLine(base.doc,{layer:'plat_boc_edges',points:[[-87.001,42],[-87.001,42.001]],manual:false,
      properties:{road,field_fids:'8,13',input_unit:'us-ft'}});
    const arc=[[-87,42],[-87.0005,42.0002],[-87.001,42]] as [number,number][];
    const curve=addLine(other.doc,{layer:'plat_boc_edges',points:arc,manual:false,
      properties:{source:'manual_corner_fit',corner_fit_arcs:[arc]}});
    return {...curve,data:base.data,sourceIds:[base.id,other.id]};
  }
  it('recovers legacy corners from exact connected surveyed BOC endpoints',()=>{
    const {doc,id,data}=corner();
    const result=resolveRowFieldReference(doc,id,data,'/field.geojson');
    expect(result.error).toBe('');
    expect(result.reference?.sourceId).toBe(id);
    expect(referenceGap(result.reference!)?.native).toBe(18);
  });
  it('uses saved corner source IDs without treating the corner as a cul-de-sac',()=>{
    const {doc,id,data,sourceIds}=corner();
    const curve=doc.lines[id];
    const linked={...doc,lines:{...doc.lines,[id]:{...curve,points:[[-86,41],[-86.001,41]] as [number,number][],
      properties:{...curve.properties,corner_source_line_ids:sourceIds}}}};
    expect(resolveRowFieldReference(linked,id,data,'/field.geojson').error).toBe('');
  });
  it('rejects connected corners from different surveyed roads',()=>{
    const {doc,id,data}=corner('Another Road');
    expect(resolveRowFieldReference(doc,id,data,'/field.geojson').error).toContain('unambiguous');
  });
  it('does not link a nearby disconnected corner to a survey',()=>{
    const {doc,id,data}=corner();
    const curve=doc.lines[id];
    const disconnected={...doc,lines:{...doc.lines,[id]:{...curve,
      points:curve.points.map(([lng,lat])=>[lng+1e-8,lat] as [number,number])}}};
    expect(resolveRowFieldReference(disconnected,id,data,'/field.geojson').reference).toBeNull();
  });
});
