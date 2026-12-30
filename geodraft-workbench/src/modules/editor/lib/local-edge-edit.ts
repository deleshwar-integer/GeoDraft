import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import type { EditorDocument, EditorLine } from './types';
import { culDeSacOwners } from './cul-de-sac';

export interface LocalControl { point: LngLat; distance: number }
const length=(a:Point2,b:Point2)=>Math.hypot(b[0]-a[0],b[1]-a[1]);
const finitePoint=(p:unknown):p is LngLat=>Array.isArray(p)&&p.length===2&&p.every(v=>typeof v==='number'&&Number.isFinite(v));
const clamp=(n:number)=>Math.max(0,Math.min(1,n));

export function edgePath(line: EditorLine) {
  const frame=localFrame(line.points[0]);
  const xy=line.points.map(frame.toLocal);
  const distances=[0];
  for(let i=1;i<xy.length;i++) distances.push(distances[i-1]+length(xy[i-1],xy[i]));
  const total=distances.at(-1)!;
  function at(distance:number):LngLat {
    if(distance<=0) return line.points[0];
    if(distance>=total) return line.points.at(-1)!;
    const i=distances.findIndex(value=>value>=distance);
    const span=distances[i]-distances[i-1];
    const t=span?(distance-distances[i-1])/span:0;
    return frame.toLngLat(xy[i-1][0]+(xy[i][0]-xy[i-1][0])*t,xy[i-1][1]+(xy[i][1]-xy[i-1][1])*t);
  }
  function nearest(point:LngLat) {
    const p=frame.toLocal(point);
    let result={distance:0,error:Infinity};
    for(let i=1;i<xy.length;i++){
      const a=xy[i-1],b=xy[i],dx=b[0]-a[0],dy=b[1]-a[1],squared=dx*dx+dy*dy;
      const t=squared?clamp(((p[0]-a[0])*dx+(p[1]-a[1])*dy)/squared):0;
      const error=Math.hypot(p[0]-a[0]-dx*t,p[1]-a[1]-dy*t);
      if(error<result.error) result={distance:distances[i-1]+(distances[i]-distances[i-1])*t,error};
    }
    return result;
  }
  return {frame,xy,distances,total,at,nearest};
}


const unit=(a:Point2,b:Point2):Point2=>{
  const n=length(a,b);return n>1e-9?[(b[0]-a[0])/n,(b[1]-a[1])/n]:[1,0];
};
function tangent(info:ReturnType<typeof edgePath>,distance:number):Point2 {
  return unit(info.frame.toLocal(info.at(Math.max(0,distance-0.05))),
    info.frame.toLocal(info.at(Math.min(info.total,distance+0.05))));
}
function bezier(a:Point2,b:Point2,ta:Point2,tb:Point2,t:number):Point2 {
  const reach=length(a,b)/3,q=1-t;
  const p:Point2=[a[0]+ta[0]*reach,a[1]+ta[1]*reach];
  const r:Point2=[b[0]-tb[0]*reach,b[1]-tb[1]*reach];
  return [q*q*q*a[0]+3*q*q*t*p[0]+3*q*t*t*r[0]+t*t*t*b[0],
    q*q*q*a[1]+3*q*q*t*p[1]+3*q*t*t*r[1]+t*t*t*b[1]];
}

/** Smooth through the sparse controls to remove existing spikes without moving controls. */
export function smoothLocalEdge(doc:EditorDocument,id:string,detail=8):EditorDocument {
  const line=doc.lines[id];
  if(!line||!culDeSacOwners(doc).has(id)) return doc;
  const controls=localEdgeControls(line,detail),info=edgePath(line),points:LngLat[]=[];
  if(controls.length<2) return doc;
  const xy=controls.map(c=>info.frame.toLocal(c.point));
  const directions=controls.map((c,i)=>i===0||i===controls.length-1?tangent(info,c.distance):unit(xy[i-1],xy[i+1]));
  for(let i=1;i<controls.length;i++){
    const steps=Math.min(256,Math.max(12,Math.ceil(length(xy[i-1],xy[i])/0.25)));
    for(let j=0;j<steps;j++) points.push(j===0?controls[i-1].point:
      info.frame.toLngLat(...bezier(xy[i-1],xy[i],directions[i-1],directions[i],j/steps)));
  }
  points.push(controls.at(-1)!.point);
  return {...doc,lines:{...doc.lines,[id]:{...line,points,properties:{...line.properties,
    local_edge_edit:true,local_edge_controls:controls.map(c=>c.point),local_edge_control_count:detail}}}};
}

/** Sparse controls are separate from rendering samples, and survive local edits. */
export function localEdgeControls(line:EditorLine, detail=8):LocalControl[] {
  if(line.points.length<2) return [];
  const p=edgePath(line);
  if(p.total<0.001) return [];
  const stored=line.properties.local_edge_controls;
  if(line.properties.local_edge_control_count===detail&&Array.isArray(stored)
    &&stored.length>=2&&stored.length<=64&&stored.every(finitePoint)){
    const controls=stored.map(point=>({point,distance:p.nearest(point).distance,error:p.nearest(point).error}));
    if(controls.every(c=>c.error<0.02)) return controls.sort((a,b)=>a.distance-b.distance).map(({point,distance})=>({point,distance}));
  }
  const isBulb=!!line.properties.cul_de_sac||Array.isArray(line.properties.source_line_ids);
  const count=isBulb?detail:Math.max(3,Math.ceil(detail/3));
  const distances=Array.from({length:count},(_,i)=>p.total*i/(count-1));
  return distances.map(distance=>({point:p.at(distance),distance}));
}

export function addLocalEdgeControl(doc:EditorDocument,id:string,point:LngLat,detail=8):EditorDocument {
  const line=doc.lines[id];
  if(!line||!finitePoint(point)||!culDeSacOwners(doc).has(id)) return doc;
  const p=edgePath(line),controls=localEdgeControls(line,detail),distance=p.nearest(point).distance;
  if(controls.length>=32||controls.some(c=>Math.abs(c.distance-distance)<0.1)) return doc;
  const points=[...controls,{point:p.at(distance),distance}].sort((a,b)=>a.distance-b.distance).map(c=>c.point);
  return {...doc,lines:{...doc.lines,[id]:{...line,properties:{...line.properties,
    local_edge_controls:points,local_edge_control_count:detail}}}};
}

/** Move only the span between neighbouring controls, with a smooth fade to fixed boundaries. */
export function deformLocalEdge(doc:EditorDocument,id:string,distance:number,target:LngLat,detail=8,allowUnmanaged=false):EditorDocument {
  const original=doc.lines[id];
  const owners=culDeSacOwners(doc);
  if(!original||(!allowUnmanaged&&!owners.has(id))||!finitePoint(target)||!Number.isFinite(distance)) return doc;
  const p=edgePath(original),controls=localEdgeControls(original,detail);
  const selected=controls.reduce((best,c,i)=>Math.abs(c.distance-distance)<Math.abs(controls[best].distance-distance)?i:best,0);
  if(!controls.length||Math.abs(controls[selected].distance-distance)>0.05) return doc;
  const from=p.frame.toLocal(controls[selected].point),to=p.frame.toLocal(target);
  const delta:Point2=[to[0]-from[0],to[1]-from[1]];
  if(Math.hypot(...delta)<1e-8) return doc;
  let next=doc;

  function move(line:EditorLine,index:number,point:LngLat) {
    const info=edgePath(line),handles=localEdgeControls(line,detail);
    const control=handles[index];
    const before=handles[index-1]?.distance??control.distance;
    const after=handles[index+1]?.distance??control.distance;

    const a=info.frame.toLocal(info.at(before)),b=info.frame.toLocal(point),c=info.frame.toLocal(info.at(after));
    const ta=tangent(info,before),tc=tangent(info,after);
    const tb=index===0||index===handles.length-1?tangent(info,control.distance):unit(a,c);
    const samples=new Set(info.distances);
    samples.add(before);samples.add(control.distance);samples.add(after);
    // Straight segments need display samples only inside the edited span.
    for(let i=1;i<info.distances.length;i++){
      const left=Math.max(before,info.distances[i-1]),right=Math.min(after,info.distances[i]);
      if(right<=left) continue;
      const steps=Math.min(256,Math.max(1,Math.ceil((right-left)/0.5)));
      for(let j=0;j<=steps;j++) samples.add(left+(right-left)*j/steps);
    }
    const sorted=[...samples].sort((a,b)=>a-b).filter((s,i,a)=>!i||s-a[i-1]>1e-6);
    const points=sorted.map(s=>{
      if(Math.abs(s-control.distance)<1e-7) return point;

      const originalIndex=info.distances.indexOf(s);
      const old=originalIndex>=0?line.points[originalIndex]:info.at(s);
      if(s<=before||s>=after) return old;
      const xy=s<control.distance
        ? bezier(a,b,ta,tb,(s-before)/(control.distance-before))
        : bezier(b,c,tb,tc,(s-control.distance)/(after-control.distance));
      return info.frame.toLngLat(...xy);
    });
    // An endpoint is copied verbatim so the shared join remains exactly identical.
    if(index===0) points[0]=point;
    if(index===handles.length-1) points[points.length-1]=point;
    const properties={...line.properties,local_edge_edit:true,
      local_edge_controls:handles.map((c,i)=>i===index?point:c.point),local_edge_control_count:detail};
    next={...next,lines:{...next.lines,[line.id]:{...line,points,properties}}};
  }
  move(original,selected,target);
  const isEndpoint=selected===0||selected===controls.length-1;
  if(isEndpoint){
    const shared=controls[selected].point;
    const reference=localFrame(shared);
    const members=new Set((owners.get(id)??[]).flatMap(owner=>{
      const source=doc.lines[owner].properties.source_line_ids;
      return [owner,...(Array.isArray(source)?source.filter((id):id is string=>typeof id==='string'):[])];
    }));
    for(const otherId of members){
      if(otherId===id||!doc.lines[otherId]) continue;
      const other=doc.lines[otherId],otherControls=localEdgeControls(other,detail);
      const match=[0,otherControls.length-1].find(index=>{
        const c=otherControls[index];return c&&Math.hypot(...reference.toLocal(c.point))<0.005;
      });
      if(match!==undefined) move(other,match,target);
    }
  }
  return next;
}


/** Three temporary fine-edit points near the cursor, never a dot at every sample. */
export function localDetailControls(line:EditorLine,cursor:LngLat,radius:number,detail=8) {
  if(!finitePoint(cursor)||!Number.isFinite(radius)||radius<=0) return [];
  const info=edgePath(line),controls=localEdgeControls(line,detail),near=info.nearest(cursor).distance;
  return [-0.65,0,0.65].map(offset=>near+radius*offset).filter(distance=>
    distance>0.05&&distance<info.total-0.05
    &&controls.every(c=>Math.abs(c.distance-distance)>radius*0.3)
  ).map(distance=>({point:info.at(distance),distance,radius}));
}

/** Fine edits stay between nearby fixed anchors; they do not add permanent green squares. */
export function deformEdgeDetail(doc:EditorDocument,id:string,from:LngLat,target:LngLat,radius:number,detail=8):EditorDocument {
  const line=doc.lines[id];
  if(!line||!finitePoint(from)||!finitePoint(target)||!Number.isFinite(radius)||radius<=0
    ||!culDeSacOwners(doc).has(id)) return doc;
  const info=edgePath(line),controls=localEdgeControls(line,detail),distance=info.nearest(from).distance;
  const before=controls.filter(c=>c.distance<distance-0.001).at(-1);
  const after=controls.find(c=>c.distance>distance+0.001);
  if(!before||!after||controls.some(c=>Math.abs(c.distance-distance)<0.05)) return doc;
  const left=Math.max(before.distance,distance-radius);
  const right=Math.min(after.distance,distance+radius);
  if(distance-left<0.01||right-distance<0.01) return doc;
  const added=[...controls,{point:info.at(left),distance:left},
    {point:info.at(distance),distance},{point:info.at(right),distance:right}]
    .sort((a,b)=>a.distance-b.distance).filter((c,i,a)=>!i||c.distance-a[i-1].distance>0.001);
  const staged={...doc,lines:{...doc.lines,[id]:{...line,properties:{...line.properties,
    local_edge_controls:added.map(c=>c.point),local_edge_control_count:detail}}}};
  const moved=deformLocalEdge(staged,id,distance,target,detail);
  if(moved===staged) return doc;
  const changed=moved.lines[id];
  return {...moved,lines:{...moved.lines,[id]:{...changed,properties:{...changed.properties,
    local_edge_controls:controls.map(c=>c.point),local_edge_control_count:detail}}}};
}


/** Screen-spaced automatic points between square anchors, independent of sample density. */
export function automaticEdgeDetails(line:EditorLine,project:(point:LngLat)=>[number,number],detail=8) {
  const info=edgePath(line),squares=localEdgeControls(line,detail);
  const result:LocalControl[]=[];
  for(let i=1;i<squares.length;i++){
    const start=squares[i-1].distance,end=squares[i].distance;
    let pixels=0,previous=project(info.at(start));
    for(let j=1;j<=12;j++){
      const next=project(info.at(start+(end-start)*j/12));
      pixels+=Math.hypot(next[0]-previous[0],next[1]-previous[1]);previous=next;
    }
    // At least ~48px between interactive points; additional candidates remain spaced as the user zooms.
    const count=pixels<96?0:Math.min(64,Math.max(1,Math.floor(pixels/120)));
    for(let j=1;j<=count;j++){
      const distance=start+(end-start)*j/(count+1);
      result.push({point:info.at(distance),distance});
    }
  }
  return result;
}

/** Smoothly reshape one anchor interval through an automatic point, preserving green anchors. */
export function deformAutomaticDetail(doc:EditorDocument,id:string,from:LngLat,target:LngLat,detail=8,allowUnmanaged=false) {
  const line=doc.lines[id];
  if(!line||!finitePoint(from)||!finitePoint(target)||(!allowUnmanaged&&!culDeSacOwners(doc).has(id)))return doc;
  const info=edgePath(line),controls=localEdgeControls(line,detail),distance=info.nearest(from).distance;
  const left=controls.filter(c=>c.distance<distance-0.05).at(-1);
  const right=controls.find(c=>c.distance>distance+0.05);
  if(!left||!right||controls.some(c=>Math.abs(c.distance-distance)<0.05))return doc;
  const staged={...doc,lines:{...doc.lines,[id]:{...line,properties:{...line.properties,
    local_edge_controls:[...controls,{point:info.at(distance),distance}].sort((a,b)=>a.distance-b.distance).map(c=>c.point),
    local_edge_control_count:detail}}}};
  const moved=deformLocalEdge(staged,id,distance,target,detail,allowUnmanaged);
  if(moved===staged)return doc;
  const changed=moved.lines[id];
  return {...moved,lines:{...moved.lines,[id]:{...changed,properties:{...changed.properties,
    local_edge_controls:controls.map(c=>c.point),local_edge_control_count:detail}}}};
}
