import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import type { CornerPick } from './corner-fit';
import { addLine, setLinePoints } from './document-ops';
import { MANUAL_LAYER, type EditorDocument } from './types';

export interface CulOptions { bulbFt: string; entryFt: string; exitFt?: string }
const FT = 0.3048;
const sub = (a: Point2, b: Point2): Point2 => [a[0]-b[0], a[1]-b[1]];
const add = (a: Point2, b: Point2): Point2 => [a[0]+b[0], a[1]+b[1]];
const mul = (a: Point2, n: number): Point2 => [a[0]*n,a[1]*n];
const dot = (a: Point2,b: Point2) => a[0]*b[0]+a[1]*b[1];
const cross = (a: Point2,b: Point2) => a[0]*b[1]-a[1]*b[0];
const norm = (a: Point2) => Math.hypot(...a);
const tau = 2*Math.PI;
const positive = (a: number) => (a%tau+tau)%tau;


interface CulRecipe {
  version: 1;
  picks: CornerPick[];
  clicks: LngLat[];
  options: CulOptions;
  sources: { id: string; points: LngLat[]; trimmed: LngLat[] }[];
  connector: LngLat[];
}
const validPoints = (value: unknown): value is LngLat[] => Array.isArray(value) && value.length>=2
  && value.every(p=>Array.isArray(p)&&p.length===2&&p.every(v=>typeof v==='number'&&Number.isFinite(v)));
const samePoints = (a: readonly LngLat[],b: readonly LngLat[]) => a.length===b.length
  && a.every((p,i)=>p[0]===b[i][0]&&p[1]===b[i][1]);

/** Reopen the saved construction only while its linked source geometry is intact. */
export function culDeSacEdit(doc: EditorDocument, id: string, recover = false) {
  const line=doc.lines[id];
  if (!line) return null;
  let recipe=line.properties.cul_de_sac as CulRecipe | undefined;
  if (!recipe) {
    // Recover cul-de-sacs made before construction recipes were saved.
    const ids=line.properties.source_line_ids;
    const arcs=line.properties.corner_fit_arcs;
    if (!Array.isArray(ids)||ids.length!==2||!Array.isArray(arcs)||arcs.length!==4
      ||!arcs.every(validPoints)||!ids.every(id=>typeof id==='string'&&doc.lines[id])) return null;
    const joined=arcs.flatMap((arc,i)=>i ? arc.slice(1) : arc);
    if (!recover && !samePoints(line.points,joined)) return null;
    const picks: CornerPick[]=[];
    for(let i=0;i<2;i++){
      const source=doc.lines[ids[i]];
      const end=i===0?joined[0]:joined.at(-1)!;
      const startMatches=samePoints([source.points[0]],[end]);
      const endMatches=samePoints([source.points.at(-1)!],[end]);
      if (!recover&&!startMatches&&!endMatches) return null;
      picks.push({lineId:source.id,segment:startMatches?0:source.points.length-2,point:end});
    }
    recipe={version:1,picks,clicks:[arcs[1][0],arcs[1].at(-1)!,arcs[2].at(-1)!],
      options:{bulbFt:String(line.properties.bulb_radius_ft),entryFt:String(line.properties.entry_radius_ft),exitFt:line.properties.exit_radius_ft===undefined?'':String(line.properties.exit_radius_ft)},
      sources:ids.map(id=>({id,points:doc.lines[id].points,trimmed:doc.lines[id].points})),connector:joined};
  }
  if (recipe.version!==1 || !Array.isArray(recipe.picks)||recipe.picks.length!==2
    || !validPoints(recipe.clicks)||recipe.clicks.length!==3 || !validPoints(recipe.connector)
    || !recipe.options || typeof recipe.options.bulbFt!=='string'||typeof recipe.options.entryFt!=='string'
    || (recipe.options.exitFt!==undefined && typeof recipe.options.exitFt!=='string')
    || !Array.isArray(recipe.sources)||recipe.sources.length!==2||(!recover&&!samePoints(line.points,recipe.connector))) return null;
  let restored=doc;
  for(let i=0;i<2;i++){
    const source=recipe.sources[i],pick=recipe.picks[i];
    if (!source||!pick||source.id===id||source.id!==pick.lineId||!Number.isInteger(pick.segment)
      || !validPoints(source.points)||!validPoints(source.trimmed)||!doc.lines[source.id]
      || (!recover&&!samePoints(doc.lines[source.id].points,source.trimmed))) return null;
    if(!recover) restored=setLinePoints(restored,source.id,source.points);
  }
  if(recipe.sources[0].id===recipe.sources[1].id) return null;

  const picks=recover?recipe.sources.map((source,i)=>{
    const points=doc.lines[source.id].points;
    const target=i===0?recipe.connector[0]:recipe.connector.at(-1)!;
    const frame=localFrame(target);
    const atStart=norm(frame.toLocal(points[0]))<norm(frame.toLocal(points.at(-1)!));
    return {lineId:source.id,segment:atStart?0:points.length-2,point:atStart?points[0]:points.at(-1)!};
  }):recipe.picks;
  return {doc:restored,picks,clicks:recipe.clicks,options:recipe.options};

}


/** Membership is structural; a damaged construction still needs its dedicated controls. */
export function culDeSacOwners(doc: EditorDocument) {
  const owners=new Map<string,string[]>();
  for(const id of doc.order){
    const line=doc.lines[id];
    const sources=line.properties.source_line_ids;
    if(!Array.isArray(sources)||sources.length!==2
      ||!sources.every(value=>typeof value==='string')
      ||(!line.properties.cul_de_sac&&!Array.isArray(line.properties.corner_fit_arcs))) continue;
    for(const member of [id,...sources]){
      const existing=owners.get(member)??[];
      owners.set(member,[...existing,id]);
    }
  }
  return owners;
}

export function selectedCulDeSac(doc: EditorDocument, selected: readonly string[]) {
  const owners=culDeSacOwners(doc);
  const ids=[...new Set(selected.flatMap(id=>owners.get(id)??[]))];
  return ids.length===1?ids[0]:null;
}

/** Two terminal supports, a surveyed/visually picked circle, and reverse tangent entry arcs. */
export function fitCulDeSac(doc: EditorDocument, picks: readonly CornerPick[], clicks: readonly LngLat[], options: CulOptions, editingId: string | null = null, recover = false) {
  let fittedCenter: LngLat | null=null;
  let fittedRadiusFt=0;
  let bulbPoints: LngLat[]=[];
  let entryRadiusFt=0;
  let exitRadiusFt=0;
  const approachNotes:string[]=[];
  const fail = (error: string) => ({ error, approachNotes, center:fittedCenter, bulbPoints, radiusFt:fittedRadiusFt, entryRadiusFt, exitRadiusFt, paths: [] as LngLat[][], arcs: [] as LngLat[][], apply: null });
  if (editingId) {
    const saved=culDeSacEdit(doc,editingId,recover);
    if (!saved) return fail('The linked road edges or bulb have changed. Cancel and create a new fit using the current edges.');
    doc=saved.doc;
  }
  if (picks.length !== 2 || clicks.length !== 3) return fail('Pick two terminal road edges, then three points around the bulb.');
  if (picks[0].lineId === picks[1].lineId) return fail('Pick two different road edge lines.');
  const frame = localFrame(clicks[0]);
  const [b,c] = clicks.slice(1).map(frame.toLocal);
  const area = cross(b,c);
  if (norm(b)<0.05 || norm(c)<0.05 || Math.abs(area)<1e-4*norm(b)*norm(c))
    return fail('The three bulb points must be distinct and form a circle.');
  const center: Point2 = [(c[1]*dot(b,b)-b[1]*dot(c,c))/(2*area), (b[0]*dot(c,c)-c[0]*dot(b,b))/(2*area)];
  const autoRadius = norm(center);
  const radius = options.bulbFt.trim() ? Number(options.bulbFt)*FT : autoRadius;

  const requestedEntry = options.entryFt.trim() ? Number(options.entryFt)*FT : null;
  const requestedExit = options.exitFt?.trim() ? Number(options.exitFt)*FT : requestedEntry;
  if (!Number.isFinite(radius)||radius<=0
    ||[requestedEntry,requestedExit].some(v=>v!==null&&(!Number.isFinite(v)||v<=0)))
    return fail('Use positive radii in feet, or leave entry and exit blank for automatic fitting.');
  fittedCenter=frame.toLngLat(...center);
  fittedRadiusFt=radius/FT;
  bulbPoints=clicks.map(p=>{
    const relative=sub(frame.toLocal(p),center);
    return frame.toLngLat(...add(center,mul(relative,radius/autoRadius)));
  });


  let approachError='';
  const legs = picks.map((pick,index) => {
    const reject=(message:string)=>{
      approachError ||= 'Edge '+(index+1)+': '+message;
      return null;
    };
    const line = doc.lines[pick.lineId];
    if (!line || line.points.length<2) return reject('road edge is missing.');
    if(!Number.isInteger(pick.segment)||pick.segment<0||pick.segment>=line.points.length-1)
      return reject('pick a valid road segment.');

    // The bulb location determines the approach end, regardless of drawing direction.
    const reverse=norm(sub(frame.toLocal(line.points[0]),center))
      < norm(sub(frame.toLocal(line.points.at(-1)!),center));
    const points = reverse ? [...line.points].reverse() : [...line.points];
    const local=points.map(frame.toLocal);
    const end=local.at(-1)!;
    let runStart=local.length-2;
    while(runStart>0&&norm(sub(end,local[runStart]))<0.05) runStart--;
    const length=norm(sub(end,local[runStart]));
    if(length<0.05) return reject('the approach has no usable straight length.');
    const u=mul(sub(end,local[runStart]),1/length);
    // Walk across short, collinear segments. Never trim through an actual bend.
    while(runStart>0){
      const previous=local[runStart-1];
      const segment=sub(local[runStart],previous);
      const size=norm(segment);
      if(size<0.001){runStart--;continue;}
      if(dot(mul(segment,1/size),u)<Math.cos(3*Math.PI/180)
        ||Math.abs(cross(u,sub(previous,end)))>0.02) break;
      runStart--;
    }
    const pickedSegment=reverse ? points.length-2-pick.segment : pick.segment;
    if(pickedSegment<runStart)
      approachNotes.push('Edge '+(index+1)+': using the terminal straight approach after the bend. The existing bend is preserved.');
    const a=local[runStart];
    const projection=dot(sub(center,a),u);
    const side=cross(u,sub(center,a))>0?1:-1;
    const normal: Point2=[-u[1]*side,u[0]*side];
    const distance=dot(sub(center,a),normal);
    if(distance<0.05)
      return reject('this line passes through the bulb centre. Pick a road boundary rather than the centreline.');
    if(radius<=distance+0.01)
      return reject('the bulb radius must exceed '+(distance/FT).toFixed(2)+' ft to reach this road edge. Refit the bulb points or increase its radius.');
    // For an external tangent reverse curve: setback^2 = R^2-d^2 + 2*r*(R-d).
    const available=projection-0.05;
    const maxTransition=(available**2-(radius**2-distance**2))/(2*(radius-distance));
    if(available<=0||maxTransition<=0.02)
      return reject('there is not enough straight approach before the bulb. Extend the source edge away from the bulb or move/refit the bulb; this fit will not trim through a road bend.');
    const requested=index===0?requestedEntry:requestedExit;
    const transition=requested??Math.min(radius*0.3,maxTransition*0.9);
    if(transition>maxTransition)
      return reject('the join radius exceeds the available straight approach. Use Auto fit or a radius below '+(maxTransition/FT).toFixed(2)+' ft.');
    if(index===0) entryRadiusFt=transition/FT;
    else exitRadiusFt=transition/FT;
    const setback=Math.sqrt((radius+transition)**2-(distance+transition)**2);
    const along=projection-setback;
    const foot=add(a,mul(u,along));
    const fillet=sub(foot,mul(normal,transition));
    const contact=add(center,mul(sub(fillet,center),radius/(radius+transition)));
    // Retain the original vertices up to the tangent, including every preceding bend.
    let keepThrough=runStart;
    while(keepThrough+1<local.length-1
      &&dot(sub(local[keepThrough+1],a),u)<along-0.001) keepThrough++;
    const kept=points.slice(0,keepThrough+1);
    return {line,points,reverse,u,normal,foot,fillet,contact,kept};
  });
  const [left,right] = legs;
  if (!left || !right) return fail(approachError);
  if (dot(left.u,right.u)<0.95 || dot(left.normal,right.normal)>-0.95)
    return fail('Pick opposite edges approaching the same bulb. This tool supports approximately parallel road approaches.');

  const toGeo = (p: Point2) => frame.toLngLat(...p);
  function circular(o: Point2, start: Point2, end: Point2, sweep?: number) {
    const from = Math.atan2(start[1]-o[1],start[0]-o[0]);
    const to = Math.atan2(end[1]-o[1],end[0]-o[0]);
    const angle = sweep ?? ((to-from+3*Math.PI)%tau-Math.PI);
    const r = norm(sub(start,o));
    const steps = Math.max(8,Math.ceil(Math.abs(angle)/(Math.PI/180)));
    return Array.from({length:steps+1},(_,i)=>i===0?toGeo(start):i===steps?toGeo(end):
      toGeo([o[0]+r*Math.cos(from+angle*i/steps),o[1]+r*Math.sin(from+angle*i/steps)]));
  }
  const startAngle = Math.atan2(left.contact[1]-center[1],left.contact[0]-center[0]);
  const endAngle = Math.atan2(right.contact[1]-center[1],right.contact[0]-center[0]);
  // Follow the bulb in the direction tangent to the first reverse curve, keeping the front of the bulb.
  // The first fillet arrives with the same tangent as the incoming support.
  const entrySign = cross(sub(left.foot,left.fillet),left.u)>0 ? 1 : -1;
  const bulbSign = -entrySign;
  const sweep = bulbSign>0 ? positive(endAngle-startAngle) : -positive(startAngle-endAngle);
  if (Math.abs(sweep)<Math.PI || Math.abs(sweep)>tau-0.01) return fail('The fitted bulb does not produce a valid forward turning loop.');
  const first = circular(left.fillet,left.foot,left.contact);
  const bulb = circular(center,left.contact,right.contact,sweep);
  const last = circular(right.fillet,right.contact,right.foot);
  // Split the major arc for reliable native DXF arc reconstruction.
  const mid = Math.floor(bulb.length/2);
  const arcs = [first,bulb.slice(0,mid+1),bulb.slice(mid),last];
  const connector = [...first,...bulb.slice(1),...last.slice(1)];
  const trimmed = legs.map(leg => {
    const points = [...leg!.kept,toGeo(leg!.foot)];
    return leg!.reverse ? points.reverse() : points;
  });
  return { error: '', approachNotes, center: toGeo(center), bulbPoints, radiusFt: radius/FT, entryRadiusFt, exitRadiusFt, arcs, paths: [trimmed[0],connector,trimmed[1]], apply: () => {
    let next = doc;
    legs.forEach((leg,i)=> { next=setLinePoints(next,leg!.line.id,trimmed[i]); });
    const layer = left.line.layer===right.line.layer ? left.line.layer : MANUAL_LAYER;

    const recipe: CulRecipe={version:1,picks:[...picks],clicks:[...clicks],options:{...options},
      sources:legs.map((leg,i)=>({id:leg!.line.id,points:leg!.line.points,trimmed:trimmed[i]})),connector};
    const properties={...(editingId?doc.lines[editingId].properties:{}),
      source:'manual_cul_de_sac',corner_fit_arcs:arcs,bulb_radius_ft:radius/FT,entry_radius_ft:entryRadiusFt,exit_radius_ft:exitRadiusFt,
      source_line_ids:picks.map(p=>p.lineId),cul_de_sac:recipe};
    if(editingId) {
      next={...next,lines:{...next.lines,[editingId]:{...next.lines[editingId],points:connector,properties}}};
      return {doc:next,selected:[left.line.id,editingId,right.line.id]};
    }
    const added=addLine(next,{layer,points:connector,manual:true,properties});
    return {doc:added.doc,selected:[left.line.id,added.id,right.line.id]};

  }};
}
