import type { LngLat } from '../../../shared/types/geo';
import { dedupe,smoothCurve } from './curves';
import { edgePath,localEdgeControls } from './local-edge-edit';
import type { EditorDocument } from './types';

export interface EdgeTrace { id:string; start:number|null; end:number|null; points:LngLat[]; smooth:boolean }
export function redrawEdgeSection(doc:EditorDocument,trace:EdgeTrace,detail=8):EditorDocument {
  const line=doc.lines[trace.id];
  if(!line||trace.start===null||trace.end===null||!trace.points.length) return doc;
  const path=edgePath(line),lo=Math.min(trace.start,trace.end),hi=Math.max(trace.start,trace.end);
  if(!Number.isFinite(lo)||!Number.isFinite(hi)||lo<0||hi>path.total+1e-6||hi-lo<0.05) return doc;
  let controls=dedupe([path.at(trace.start),...trace.points.slice(1),path.at(trace.end)]);
  if(controls.some(p=>!p.every(Number.isFinite))) return doc;
  if(trace.start>trace.end) controls=controls.reverse();
  const section=trace.smooth?smoothCurve(controls):controls;
  const before=line.points.filter((_,i)=>path.distances[i]<lo-1e-6);
  const after=line.points.filter((_,i)=>path.distances[i]>hi+1e-6);
  const points=dedupe([...before,...section,...after]);
  const prior=localEdgeControls(line,detail);
  const handles=dedupe([...prior.filter(c=>c.distance<lo-1e-6).map(c=>c.point),...controls,
    ...prior.filter(c=>c.distance>hi+1e-6).map(c=>c.point)]);
  const properties={...line.properties,local_edge_edit:true,
    local_edge_controls:handles.length<=32?handles:undefined,local_edge_control_count:detail};
  return {...doc,lines:{...doc.lines,[line.id]:{...line,points,properties}}};
}
