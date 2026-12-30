import { referenceGap, type RowFieldReference } from './row-field-reference';
import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { addLine, removeLines } from './document-ops';
import { culDeSacOwners } from './cul-de-sac';
import type { EditorDocument } from './types';
import { cross, dot, norm, selfCrosses, sub, trimOffsetLoops } from './offset-geometry';
import { applyRowAroundCurve, matchRowApproaches, rowAroundCurve } from './row-around-curve';
import { savedCurves } from './saved-curves';

const FT = 0.3048;
export const ROW_GAP_TOLERANCE = 0.003048; // 0.01 ft, against the displayed polyline geometry.
export interface RowOffsetOptions { sourceId: string; gapFt: string; side: 1 | -1; replaceIds: string[]; measurementBasis?: 'existing-row'; reference?: RowFieldReference }
const same = (a:LngLat,b:LngLat) => a[0]===b[0]&&a[1]===b[1];
export const isBoc = (layer: string) => ['plat_boc_edges','road_left_edges','road_right_edges'].includes(layer);

export interface BocSource {
  id: string;
  points: LngLat[];
  /** First and last point of the curve between the straight approaches. Null for a line without one. */
  curve: [number, number] | null;
}

/** The part of a line that is a corner curve or a cul-de-sac bulb. */
function curveRange(line:EditorDocument['lines'][string]):[number,number]|null {
  if(Array.isArray(line.properties.source_line_ids))return [0,line.points.length-1];
  const curves=savedCurves(line);
  if(curves.length)return [Math.min(...curves.map(c=>c.start)),Math.max(...curves.map(c=>c.end))];
  return line.properties.source==='manual_corner_fit'?[0,line.points.length-1]:null;
}

/** Orient and join the two saved approach edges with their bulb connector. */
export function bocOffsetSource(doc:EditorDocument,id:string): BocSource | null {
  const owner = culDeSacOwners(doc).get(id);
  if (owner?.length === 1) id=owner[0];
  const line=doc.lines[id];
  if(!line || line.points.length<2) return null;
  const linked=line.properties.source_line_ids;
  if(!isBoc(line.layer)&&!(Array.isArray(linked)&&linked.length===2
    &&linked.every(id=>typeof id==='string'&&doc.lines[id]&&isBoc(doc.lines[id].layer)))) return null;
  let points=[...line.points];
  const range=curveRange(line);
  let before=0;
  const members=line.properties.source_line_ids;
  if(Array.isArray(members)&&members.length===2){
    const used=new Set<string>();
    for(const end of ['start','end'] as const){
      const at=end==='start'?points[0]:points.at(-1)!;
      const matches=members.filter((value):value is string=>typeof value==='string'&&!used.has(value)&&!!doc.lines[value])
        .map(id=>doc.lines[id]).filter(other=>same(other.points[0],at)||same(other.points.at(-1)!,at));
      if(matches.length!==1) return null;
      const other=matches[0]; used.add(other.id);
      const oriented=end==='start'
        ? (same(other.points.at(-1)!,at)?other.points:[...other.points].reverse())
        : (same(other.points[0],at)?other.points:[...other.points].reverse());
      if(end==='start')before=oriented.length-1;
      points=end==='start'?[...oriented.slice(0,-1),...points]:[...points,...oriented.slice(1)];
    }
  }
  if(!Array.isArray(members)&&Array.isArray(line.properties.corner_fit_arcs)){
    const used=new Set([id]);
    for(const end of ['start','end'] as const){
      const at=end==='start'?points[0]:points.at(-1)!;
      const matches=doc.order.filter(other=>!used.has(other)&&doc.lines[other].layer===line.layer)
        .map(other=>doc.lines[other]).filter(other=>same(other.points[0],at)||same(other.points.at(-1)!,at));
      if(matches.length!==1)continue;
      const other=matches[0];used.add(other.id);
      const oriented=end==='start'?(same(other.points.at(-1)!,at)?other.points:[...other.points].reverse())
        :(same(other.points[0],at)?other.points:[...other.points].reverse());
      if(end==='start')before=oriented.length-1;
      points=end==='start'?[...oriented.slice(0,-1),...points]:[...points,...oriented.slice(1)];
    }
  }
  return {id,points,curve:range&&[range[0]+before,range[1]+before]};
}

/** Infer the signed perpendicular gap from long, parallel straight approach segments only. */
export function detectRowGap(doc:EditorDocument,source:LngLat[],nearby=true): {gapFt:number;side:1|-1;ids:string[]}|null {
  const fallback=()=>{
    if(!nearby)return null;
    const candidates:{distance:number;value:{gapFt:number;side:1|-1;ids:string[]}}[]=[];
    const frame=localFrame(source[0]),ends=[source[0],source.at(-1)!].map(frame.toLocal);
    const tangents=[sub(frame.toLocal(source[1]),ends[0]),sub(ends[1],frame.toLocal(source.at(-2)!))];
    for(const id of doc.order){
      const line=doc.lines[id];
      if(!isBoc(line.layer)||line.points===source||line.points.length<2)continue;
      const result=detectRowGap(doc,line.points,false);if(!result)continue;
      const xy=line.points.map(frame.toLocal);
      let best=Infinity,orientation=1;
      for(let k=0;k<2;k++)for(let i=1;i<xy.length;i++){
        const d=sub(xy[i],xy[i-1]),size=dot(d,d);if(size<1e-8)continue;
        const alignment=dot(d,tangents[k])/(Math.sqrt(size)*norm(tangents[k]));if(Math.abs(alignment)<0.98)continue;
        const t=Math.max(0,Math.min(1,dot(sub(ends[k],xy[i-1]),d)/size));
        const distance=norm(sub(ends[k],[xy[i-1][0]+t*d[0],xy[i-1][1]+t*d[1]]));
        if(distance<best){best=distance;orientation=alignment>0?1:-1;}
      }
      if(best<20&&best>1e-6)candidates.push({distance:best,value:{...result,side:(result.side*orientation) as 1|-1}});
    }
    candidates.sort((a,b)=>a.distance-b.distance);
    const best=candidates[0];if(!best)return null;
    if(candidates.some(c=>c.distance<=best.distance+0.25&&(Math.abs(c.value.gapFt-best.value.gapFt)>0.05||c.value.side!==best.value.side)))return null;
    return best.value;
  };
  const frame=localFrame(source[0]),xy=source.map(frame.toLocal);
  const samples:{gap:number;id:string}[]=[];
  const rows=doc.order.filter(id=>doc.lines[id].layer==='plat_row_edges').map(id=>({id,points:doc.lines[id].points.map(frame.toLocal)}));
  for(let i=1;i<xy.length;i++){
    const d=sub(xy[i],xy[i-1]),length=norm(d);
    if(length<5) continue;
    const u:Point2=[d[0]/length,d[1]/length],n:Point2=[-u[1],u[0]];
    for(const t of [0.25,0.5,0.75]){
      const p:Point2=[xy[i-1][0]+d[0]*t,xy[i-1][1]+d[1]*t];
      let best:{gap:number;id:string}|undefined;
      for(const {id,points:row} of rows){
        for(let j=1;j<row.length;j++){
          const v=sub(row[j],row[j-1]),size=norm(v);
          if(size<1e-6||Math.abs(dot(u,v)/size)<0.995) continue;
          const denominator=cross(n,v);
          const from=sub(row[j-1],p);
          const along=cross(from,n)/denominator;
          const gap=cross(from,v)/denominator;
          if(along < -1e-8 || along>1+1e-8 || Math.abs(gap)<0.01 || Math.abs(gap)>50) continue;
          if(!best||Math.abs(gap)<Math.abs(best.gap)) best={gap,id};
        }
      }
      if(best) samples.push(best);
    }
  }
  if(samples.length<2) return fallback();
  const sorted=samples.map(s=>s.gap).sort((a,b)=>a-b),gap=sorted[Math.floor(sorted.length/2)];
  // A varying or ambiguous measured spacing must not silently become a constant value.
  if(samples.some(s=>Math.abs(s.gap-gap)>Math.max(ROW_GAP_TOLERANCE,Math.abs(gap)*0.005))) return fallback();
  return {gapFt:Math.abs(gap)/FT,side:(gap>0?1:-1) as 1|-1,ids:[...new Set(samples.map(s=>s.id))]};
}

/** A normal offset toward a bend's centre needs a gap smaller than that bend's radius. */
export function rowOffsetBendLimit(points:LngLat[],signedGap:number) {
  if(points.length<3||!Number.isFinite(signedGap)||!signedGap)return null;
  const frame=localFrame(points[0]),xy=points.map(frame.toLocal);
  let limit:{radiusFt:number;point:LngLat}|null=null;
  for(let i=1;i<xy.length-1;i++){
    const a=sub(xy[i],xy[i-1]),b=sub(xy[i+1],xy[i]),c=sub(xy[i+1],xy[i-1]);
    const la=norm(a),lb=norm(b),turn=cross(a,b);
    if(la<1e-6||lb<1e-6||turn*signedGap<=0||Math.abs(turn)/(la*lb)<1e-6)continue;
    const radiusFt=la*lb*norm(c)/(2*Math.abs(turn))/FT;
    if(Number.isFinite(radiusFt)&&(!limit||radiusFt<limit.radiusFt))limit={radiusFt,point:points[i]};
  }
  return limit;
}

/** Round the sharp joins of an offset path. */
function roundedOffsetJoins(points:Point2[],gap:number) {
  const result:Point2[]=[points[0]];
  for(let i=1;i<points.length-1;i++){
    const p=points[i],a=sub(p,points[i-1]),b=sub(points[i+1],p),la=norm(a),lb=norm(b);
    if(la<1e-7||lb<1e-7)continue;
    const angle=Math.acos(Math.max(-1,Math.min(1,dot(a,b)/(la*lb))));
    if(angle<0.12){result.push(p);continue;}
    const setback=Math.min(Math.abs(gap)*0.5,la*0.45,lb*0.45);
    const start:Point2=[p[0]-a[0]/la*setback,p[1]-a[1]/la*setback];
    const end:Point2=[p[0]+b[0]/lb*setback,p[1]+b[1]/lb*setback];
    for(let j=0;j<=16;j++){const t=j/16,u=1-t;result.push([u*u*start[0]+2*u*t*p[0]+t*t*end[0],u*u*start[1]+2*u*t*p[1]+t*t*end[1]]);}
  }
  result.push(points.at(-1)!);return result;
}
export function parallelRow(points:LngLat[],signedGap:number,trimShoulders=false) {
  const fail=(error:string,blockedPoint?:LngLat)=>({error,points:[] as LngLat[],checks:[] as {from:LngLat;to:LngLat;gapFt:number}[],maxErrorFt:Infinity,blockedPoint});
  if(!Number.isFinite(signedGap)||Math.abs(signedGap)<0.001) return fail('Enter a positive BOC-ROW gap.');
  if(points.length<2||points.length>2000||points.some(p=>!p.every(Number.isFinite))) return fail('Select a valid BOC section with at most 2,000 points.');
  const frame=localFrame(points[0]);
  const xy=points.map(frame.toLocal).filter((p,i,a)=>!i||norm(sub(p,a[i-1]))>1e-7);
  if(xy.length<2||selfCrosses(xy)) return fail('The BOC path overlaps or crosses itself. Repair it before offsetting.');
  const limit=rowOffsetBendLimit(points,signedGap);
  if(!trimShoulders&&limit&&limit.radiusFt*FT<=Math.abs(signedGap)+ROW_GAP_TOLERANCE)
    return fail(`BOC inside bend radius ${limit.radiusFt.toFixed(3)} ft is too small for the ${Math.abs(signedGap/FT).toFixed(3)} ft ROW gap. Keep the measured gap; increase this BOC bend radius above ${(Math.abs(signedGap)/FT+0.01).toFixed(3)} ft, then preview ROW again.`,limit.point);
  const directions=xy.slice(1).map((p,i)=>{const d=sub(p,xy[i]),n=norm(d);return [d[0]/n,d[1]/n] as Point2;});
  const normals=directions.map(([x,y])=>[-y,x] as Point2);
  let offset=xy.map((p,i):Point2=>{
    const before=normals[Math.max(0,i-1)],after=normals[Math.min(normals.length-1,i)];
    const denominator=1+dot(before,after);
    if(denominator<0.125) return [NaN,NaN];
    return [p[0]+signedGap*(before[0]+after[0])/denominator,p[1]+signedGap*(before[1]+after[1])/denominator];
  });
  if(offset.some(p=>!p.every(Number.isFinite))) return fail('The gap produces a sharp spike. Smooth the BOC corner or reduce the gap.');
  const originalOffset=offset;
  if(trimShoulders)offset=roundedOffsetJoins(trimOffsetLoops(offset),signedGap);
  const shoulderTrimmed=offset.length!==originalOffset.length;
  const reversed=trimShoulders?-1:directions.findIndex((u,i)=>dot(sub(offset[i+1],offset[i]),u)<=1e-7);
  if(!trimShoulders&&reversed>=0)
    return fail('The ROW offset folds back at the marked BOC segment. Refit the BOC corner and its approach to meet tangentially, or increase the bend radius. Keep the measured GPKG gap.',frame.toLngLat(...xy[reversed+1]));
  if(selfCrosses(offset))
    return fail('The ROW offset crosses itself. Repair the BOC curve or use a shorter section. Keep the measured GPKG gap.');
  const checks:{from:LngLat;to:LngLat;gapFt:number}[]=[];
  let maxError=0,adjustedChecks=0;
  for(let i=1;i<xy.length;i++) for(const t of [0.25,0.5,0.75]){
    const a=xy[i-1],d=sub(xy[i],a),p:Point2=[a[0]+d[0]*t,a[1]+d[1]*t],n=normals[i-1];
    let best=Infinity,target:Point2|undefined;
    for(let j=1;j<offset.length;j++){
      const v=sub(offset[j],offset[j-1]),w=sub(offset[j-1],p),det=cross(n,v);
      if(Math.abs(det)<1e-10) continue;
      const fraction=cross(w,n)/det, gap=cross(w,v)/det;
      if(fraction < -1e-8||fraction>1+1e-8||gap*signedGap<=0) continue;
      if(Math.abs(gap)<best){best=Math.abs(gap);target=[p[0]+n[0]*gap,p[1]+n[1]*gap];}
    }
    if(!target){if(trimShoulders){adjustedChecks++;continue;}return fail('A perpendicular check could not reach the ROW. Adjust the BOC geometry.');}
    maxError=Math.max(maxError,Math.abs(best-Math.abs(signedGap)));
    if(!trimShoulders&&maxError>ROW_GAP_TOLERANCE) return fail('The ROW fails the 0.01 ft perpendicular-gap tolerance. Reduce the gap or smooth the BOC.');
    const from=frame.toLngLat(...p),to=frame.toLngLat(...target),local=localFrame(from);
    const tangent=sub(local.toLocal(frame.toLngLat(...xy[i])),local.toLocal(frame.toLngLat(...xy[i-1])));
    const measured=Math.abs(cross(tangent,local.toLocal(to)))/norm(tangent);
    if(Number.isFinite(measured))maxError=Math.max(maxError,Math.abs(measured-Math.abs(signedGap)));
    else return fail('The perpendicular measurement is degenerate. Repair the BOC path.');
    if(!trimShoulders&&maxError>ROW_GAP_TOLERANCE)return fail('This section is too large for the 0.01 ft local measurement tolerance. Use a shorter BOC section.');
    if(Math.abs(measured-Math.abs(signedGap))>ROW_GAP_TOLERANCE)adjustedChecks++;
    checks.push({from,to,gapFt:measured/FT});
  }
  return {error:'',warning:trimShoulders&&(shoulderTrimmed||adjustedChecks)?`Tight shoulders trimmed to keep one continuous ROW. ${adjustedChecks} sample checks cannot preserve the exact perpendicular gap here; maximum measured deviation ${ (maxError/FT).toFixed(3)} ft. Review the preview before applying.`:'',points:offset.map(p=>frame.toLngLat(...p)),checks,maxErrorFt:maxError/FT,blockedPoint:undefined as LngLat|undefined};
}

/** Keep the ROW tails outside the edited BOC extent, including their exact existing joints. */
function rowTails(doc:EditorDocument,ids:string[],core:LngLat[],tolerance=ROW_GAP_TOLERANCE,partial=false) {
  if(!ids.length) return {points:core,error:''};
  const fail=(error:string)=>({points:core,error});
  if(ids.length>2) return fail('Choose one ROW path or the two approach ROW lines for this BOC section.');
  const frame=localFrame(core[0]),xy=core.map(frame.toLocal);
  const pick=(end:'start'|'end')=>{
    const p=end==='start'?xy[0]:xy.at(-1)!;
    const direction=end==='start'?sub(xy[1],xy[0]):sub(xy.at(-1)!,xy.at(-2)!);
    let best:{id:string;points:LngLat[];position:number;error:number}|undefined;
    for(const id of ids){
      const original=doc.lines[id].points;
      const row=original.map(frame.toLocal);
      for(let i=1;i<row.length;i++){
        const d=sub(row[i],row[i-1]),size=norm(d);
        if(size<1e-7||Math.abs(dot(d,direction)/(size*norm(direction)))<0.995) continue;
        const t=dot(sub(p,row[i-1]),d)/(size*size);
        if((t<0&&i!==1)||(t>1&&i!==row.length-1)) continue;
        const foot:Point2=[row[i-1][0]+d[0]*t,row[i-1][1]+d[1]*t];
        const error=norm(sub(p,foot));
        if(error>tolerance) continue;
        const forward=dot(d,direction)>0;
        const position=forward?i-1+t:row.length-1-(i-1+t);
        // Prefer an actual projection on the path over a distant extension of another approach.
        const score=error+Math.max(0,-position,position-(row.length-1));
        if(!best||score<best.error)best={id,points:forward?original:[...original].reverse(),position,error:score};
      }
    }
    return best;
  };
  const start=pick('start'),end=pick('end');
  if(partial&&ids.length===1&&(!start||!end)&&(start||end)){
    const before=start&&start.position>=0?start.points.slice(0,Math.min(start.points.length,Math.floor(start.position)+1)):[];
    const after=end&&end.position<=end.points.length-1?end.points.slice(Math.max(0,Math.ceil(end.position))):[];
    const combined=[...before,...core,...after].filter((p,i,a)=>!i||norm(sub(frame.toLocal(p),frame.toLocal(a[i-1])))>1e-7);
    return selfCrosses(combined.map(frame.toLocal))?fail('The retained ROW tail crosses the new curve.'):{points:combined,error:''};
  }
  if(!start||!end) return fail('The new ROW ends do not align with the selected existing ROW. Check the detected gap/side, or create a new ROW instead.');
  if(ids.some(id=>id!==start.id&&id!==end.id)) return fail('One selected ROW is unrelated to these BOC approaches. Deselect it.');
  if(start.id===end.id&&start.position>=end.position) return fail('The existing ROW runs in an incompatible direction for this BOC section.');
  const before=start.position<0?[]:start.points.slice(0,Math.min(start.points.length,Math.floor(start.position)+1));
  const after=end.position> end.points.length-1?[]:end.points.slice(Math.max(0,Math.ceil(end.position)));
  const combined=[...before,...core,...after].filter((p,i,a)=>!i||norm(sub(frame.toLocal(p),frame.toLocal(a[i-1])))>1e-7);
  // Outside joins must retain the original coordinates rather than a reprojected near-copy.
  if(before.length&&norm(localFrame(core[0]).toLocal(before.at(-1)!))<1e-7)combined[before.length-1]=core[0];
  if(selfCrosses(combined.map(frame.toLocal)))return fail('The updated curve crosses a retained ROW tail. Use a shorter matching section.');
  return {points:combined,error:''};
}

export interface RowOffsetFit {
  error: string;
  warning?: string;
  points: LngLat[];
  checks: { from: LngLat; to: LngLat; gapFt: number }[];
  maxErrorFt: number;
  source: BocSource | null;
  blockedPoint: LngLat | undefined;
  /** Set when the ROW beside both approaches was found and only the curve between them is new. */
  around?: ReturnType<typeof rowAroundCurve>;
}

export function prepareRowOffset(doc:EditorDocument,options:RowOffsetOptions): RowOffsetFit {
  const source=bocOffsetSource(doc,options.sourceId);
  if(!source) return {error:'Select an intact BOC curve or cul-de-sac with connected approach edges.',points:[] as LngLat[],checks:[],maxErrorFt:Infinity,source:null,blockedPoint:undefined as LngLat|undefined};
  const match=options.measurementBasis==='existing-row'?matchRowApproaches(doc,source):null;
  const wanted=new Set(options.replaceIds);
  if(match&&match.side===options.side&&wanted.size===match.ids.length&&match.ids.every(id=>wanted.has(id))){
    const around=rowAroundCurve(doc,source,match),{error,points,checks,maxErrorFt,blockedPoint}=around;
    return {error,points,checks,maxErrorFt,blockedPoint,source,around};
  }
  const detected=match??(options.measurementBasis==='existing-row'?detectRowGap(doc,source.points):null);
  if(options.measurementBasis==='existing-row'&&!detected)return {error:'Nearby BOC/ROW spacing is missing or varies. Select a section with a consistent perpendicular gap.',points:[] as LngLat[],checks:[],maxErrorFt:Infinity,source,blockedPoint:undefined as LngLat|undefined};
  const reference=detected?{feet:detected.gapFt}:referenceGap(options.reference);
  if(!reference||(!detected&&options.reference?.sourceId!==source.id))return {error:'Load the linked GPKG ROW/BOC measurements first. Drawn spacing is not an authoritative measurement.',points:[] as LngLat[],checks:[],maxErrorFt:Infinity,source,blockedPoint:undefined as LngLat|undefined};
  if(!Number.isFinite(Number(options.gapFt))||Math.abs(Number(options.gapFt)-reference.feet)>1e-8||options.gapFt.trim()==='')return {error:'The offset must match the selected measurement source. Re-read the nearby measurements.',points:[] as LngLat[],checks:[],maxErrorFt:Infinity,source,blockedPoint:undefined as LngLat|undefined};
  const gap=options.gapFt.trim()===''?NaN:Number(options.gapFt);
  const result=parallelRow(source.points,gap>0?gap*FT*options.side:NaN,options.measurementBasis==='existing-row');
  const ids=[...new Set(options.replaceIds)];
  if(ids.some(id=>doc.lines[id]?.layer!=='plat_row_edges')) result.error='Only ROW lines can be replaced.';
  if(!result.error){
    const joined=rowTails(doc,ids,result.points,options.measurementBasis==='existing-row'?0.03:ROW_GAP_TOLERANCE,options.measurementBasis==='existing-row');
    if(joined.error) result.error=joined.error; else result.points=joined.points;
  }
  if(!result.error){
    for(const id of ids){
      const old=doc.lines[id];
      const oldCoordinates=new Set(old.points.map(p=>p.join(',')));
      const shared=doc.order.filter(other=>!ids.includes(other)&&doc.lines[other].layer==='plat_row_edges')
        .flatMap(other=>doc.lines[other].points.filter(p=>oldCoordinates.has(p.join(','))));
      for(const endpoint of shared){
        let index=result.points.findIndex(p=>norm(localFrame(endpoint).toLocal(p))<(options.measurementBasis==='existing-row'?0.03:1e-6));
        if(index<0&&options.measurementBasis==='existing-row'){
          const frame=localFrame(endpoint),xy=result.points.map(frame.toLocal);
          let best=0.03,segment=-1;
          for(let i=1;i<xy.length;i++){
            const d=sub(xy[i],xy[i-1]),size=dot(d,d);if(size<1e-10)continue;
            const t=Math.max(0,Math.min(1,-dot(xy[i-1],d)/size));
            const distance=norm([xy[i-1][0]+t*d[0],xy[i-1][1]+t*d[1]]);
            if(distance<best){best=distance;segment=i;}
          }
          if(segment>=0){result.points.splice(segment,0,endpoint);index=segment;}
        }
        if(index<0) result.error='Replacing this ROW would break an outside joint. Use a shorter matching BOC section or create a new ROW.';
        else result.points[index]=endpoint;
      }
    }
  }
  return {...result,source};
}

export function applyRowOffset(doc:EditorDocument,options:RowOffsetOptions) {
  const fit=prepareRowOffset(doc,options);
  if(fit.error||!fit.source) return null;
  if(fit.around)return applyRowAroundCurve(doc,fit.source.id,fit.around);
  const ids=[...new Set(options.replaceIds)];
  const properties={source:'boc_row_offset',boc_source_id:fit.source.id,offset_ft:Number(options.gapFt),offset_side:options.side,
    measurement_basis:options.measurementBasis??'gpkg',offset_max_error_ft:fit.maxErrorFt,offset_warning:fit.warning,offset_tolerance_ft:0.01,offset_check_count:fit.checks.length,gpkg_measurement_reference:options.reference};
  if(ids.length){
    const copies=doc.order.filter(id=>!ids.includes(id)&&doc.lines[id].layer==='plat_row_edges'&&doc.lines[id].properties.boc_source_id===fit.source!.id);
    const next=removeLines(doc,[...ids.slice(1),...copies]),id=ids[0];
    return {doc:{...next,lines:{...next.lines,[id]:{...doc.lines[id],points:fit.points,properties:{...doc.lines[id].properties,
      ...properties,corner_fit_arcs:undefined,cul_de_sac:undefined,source_line_ids:undefined}}}},id};
  }
  return addLine({...doc,layers:doc.layers.includes('plat_row_edges')?doc.layers:[...doc.layers,'plat_row_edges']},
    {layer:'plat_row_edges',points:fit.points,properties,manual:true});
}
