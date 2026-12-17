import type { FeatureCollection } from 'geojson';
import type { EditorDocument } from './types';

const METRES = {ft:0.3048,'us-ft':1200/3937,m:1};
export interface RowFieldReference {
  sourceId:string;
  artifact:string;
  road:string;
  unit:'ft'|'us-ft'|'m';
  stations:{fid:number;rowWidth:number;bocWidth:number}[];
}
const roadKey=(value:unknown)=>typeof value==='string'?value.trim().replace(/\s+/g,' ').toLowerCase():'';
export function referenceGap(reference:RowFieldReference|undefined) {
  if(!reference||!reference.artifact||!reference.road||!reference.stations.length||!(reference.unit in METRES))return null;
  const scale=METRES[reference.unit];
  const gaps=reference.stations.map(station=>{
    const {fid,rowWidth,bocWidth}=station;
    return Number.isInteger(fid)&&Number.isFinite(rowWidth)&&Number.isFinite(bocWidth)&&bocWidth>0&&rowWidth>bocWidth
      ? (rowWidth-bocWidth)/2 : NaN;
  });
  if(gaps.some(gap=>!Number.isFinite(gap))||gaps.some(gap=>Math.abs((gap-gaps[0])*scale)>1e-8))return null;
  return {native:gaps[0],metres:gaps[0]*scale,feet:gaps[0]*scale/0.3048,unit:reference.unit==='us-ft'?'ftUS':reference.unit};
}
/** Match the selected source's recorded station IDs and road; never substitute a nearby road. */
export function resolveRowFieldReference(doc:EditorDocument,id:string,data:FeatureCollection,artifact:string) {
  const fail=(error:string)=>({error,reference:null as RowFieldReference|null});
  const line=doc.lines[id];if(!line)return fail('The selected BOC is no longer available.');
  const members=line.properties.source_line_ids ?? line.properties.corner_source_line_ids;
  const linked=Array.isArray(members)?members.filter((id):id is string=>typeof id==='string'&&!!doc.lines[id]).map(id=>doc.lines[id]):[];
  // Older fitted corners did not save their source IDs. Recover only exact endpoint
  // connections in the same layer; proximity alone cannot establish survey provenance.
  const connected=line.properties.source==='manual_corner_fit'&&Array.isArray(line.properties.corner_fit_arcs)
    ? doc.order.filter(other=>other!==id&&doc.lines[other].layer===line.layer).map(other=>doc.lines[other])
      .filter(other=>[line.points[0],line.points.at(-1)!].some(endpoint=>
        [other.points[0],other.points.at(-1)!].some(point=>point[0]===endpoint[0]&&point[1]===endpoint[1])))
    : [];
  const sources=[line,...new Map([...linked,...connected].map(source=>[source.id,source])).values()];
  const roads=[...new Set(sources.map(line=>roadKey(line.properties.road)).filter(Boolean))];
  if(roads.length!==1)return fail('The BOC has no unambiguous GPKG road reference. Link it to its surveyed road first.');
  const ids=[...new Set(sources.flatMap(line=>{
    const value=line.properties.field_fids;
    return (Array.isArray(value)?value:typeof value==='string'?value.split(','):[])
      .map(v=>typeof v==='number'?v:typeof v==='string'&&v.trim()!==''?Number(v):NaN).filter(Number.isInteger);
  }))];
  if(!ids.length)return fail('The BOC has no GPKG station IDs. The tool will not infer a measured gap from drawn lines.');
  const stations:RowFieldReference['stations']=[];
  let unit:RowFieldReference['unit']|undefined;
  for(const fid of ids){
    const matches=data.features.filter(f=>f.geometry?.type==='Point'&&f.properties?.fid===fid&&roadKey(f.properties.road)===roads[0]
      &&f.properties.feature!=='boc_midpoint');
    if(matches.length!==1)return fail(`GPKG station ${fid} is missing or ambiguous for this road.`);
    const p=matches[0].properties!;
    if(!['ft','us-ft','m'].includes(p.unit))return fail(`GPKG station ${fid} has an unknown measurement unit.`);
    if(unit&&unit!==p.unit)return fail('GPKG stations use different units. Review the survey before offsetting.');
    unit=p.unit;
    if(typeof p.row_width!=='number'||typeof p.boc_width!=='number'||!Number.isFinite(p.row_width)||!Number.isFinite(p.boc_width)
      ||p.boc_width<=0||p.row_width<=p.boc_width)return fail(`GPKG station ${fid} needs valid ROW and BOC widths, with ROW greater than BOC.`);
    stations.push({fid,rowWidth:p.row_width,bocWidth:p.boc_width});
  }
  if(!unit)return fail('No GPKG width measurements were found.');
  const sourceUnits=sources.map(line=>line.properties.input_unit).filter(value=>value!==undefined);
  if(sourceUnits.some(value=>value!==unit))return fail('The BOC units do not match the linked GPKG measurements.');
  const reference:RowFieldReference={sourceId:id,artifact,road:roads[0],unit,stations};
  if(!referenceGap(reference))return fail('The GPKG gap varies between stations. A single constant offset cannot preserve those measurements; use station-specific sections.');
  return {error:'',reference};
}
