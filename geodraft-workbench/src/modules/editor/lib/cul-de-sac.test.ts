import { describe,it,expect } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { culDeSacEdit, culDeSacOwners, fitCulDeSac, selectedCulDeSac } from './cul-de-sac';
import { addLine,emptyDocument } from './document-ops';
import { editorReducer,initialEditorState } from '../state/editor-reducer';
import { countHandles } from './handles';
import { collectionsFromDocument } from './features';
import { drawing } from './test-drawing';
const frame=localFrame([-87,42]);
const xy=frame.toLngLat;
function example(reverse=false,mixed=false) {
  const a=addLine(emptyDocument(),{layer:'road_left_edges',points:[xy(-60,5),xy(-40,5),xy(0,5)],properties:{keep:'a'},manual:false});
  const b=addLine(a.doc,{layer:mixed?'road_right_edges':'road_left_edges',points:reverse?[xy(0,-5),xy(-40,-5),xy(-60,-5)]:[xy(-60,-5),xy(-40,-5),xy(0,-5)],properties:{keep:'b'},manual:false});
  return {doc:b.doc,picks:[{lineId:a.id,segment:1,point:xy(-5,5)},{lineId:b.id,segment:reverse?0:1,point:xy(-5,-5)}],
    clicks:[xy(0,15),xy(15,0),xy(0,-15)],options:{bulbFt:'',entryFt:'15'}};
}
const fitExample=(e=example())=>fitCulDeSac(e.doc,e.picks,e.clicks,e.options);
describe('Cul-de-sac',()=>{
  it('fits the picked circle and connects exactly to trimmed source edges',()=>{
    const e=example(); const fit=fitExample(e);
    expect(fit.error).toBe('');
    expect(fit.radiusFt).toBeCloseTo(15/0.3048,2);
    const result=fit.apply!(); const connector=result.doc.lines[result.selected[1]];
    expect(connector.points[0]).toEqual(result.doc.lines[e.picks[0].lineId].points.at(-1));
    expect(connector.points.at(-1)).toEqual(result.doc.lines[e.picks[1].lineId].points.at(-1));
    expect(result.doc.lines[e.picks[0].lineId].points.slice(0,2)).toEqual(e.doc.lines[e.picks[0].lineId].points.slice(0,2));
    expect(result.doc.lines[e.picks[0].lineId].properties).toEqual({keep:'a'});
    expect(e.doc.lines[e.picks[0].lineId].points.at(-1)).toEqual(xy(0,5));
    for(const arc of fit.arcs.slice(1,3)) for(const p of arc) expect(Math.hypot(...frame.toLocal(p))).toBeCloseTo(15,3);
    expect(Math.max(...connector.points.map(p=>frame.toLocal(p)[0]))).toBeGreaterThan(14.99);
    expect(Math.min(...connector.points.map(p=>frame.toLocal(p)[0]))).toBeGreaterThan(-25);
  });
  it('has tangent joins at both supports and each arc junction',()=>{
    const fit=fitExample(); const vectors=fit.arcs.map(a=>a.map(frame.toLocal));
    const direction=(a:number[],b:number[])=>Math.atan2(b[1]-a[1],b[0]-a[0]);
    expect(Math.abs(direction(vectors[0][0],vectors[0][1]))).toBeLessThan(0.02);
    expect(Math.abs(Math.abs(direction(vectors[3].at(-2)!,vectors[3].at(-1)!))-Math.PI)).toBeLessThan(0.02);
    for(let i=0;i<3;i++){
      const a=direction(vectors[i].at(-2)!,vectors[i].at(-1)!);
      const b=direction(vectors[i+1][0],vectors[i+1][1]);
      expect(Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)))).toBeLessThan(0.025);
    }
  });
  it('handles reversed source direction and mixed layers',()=>{
    const e=example(true,true); const fit=fitExample(e);
    const result=fit.apply!(); const connector=result.doc.lines[result.selected[1]];
    expect(connector.layer).toBe('observed_road_edges');
    expect(connector.points.at(-1)).toEqual(result.doc.lines[e.picks[1].lineId].points[0]);
    expect(result.doc.lines[e.picks[1].lineId].layer).toBe('road_right_edges');
  });
  it('works when edge selection order and click order are reversed',()=>{
    const e=example(); e.picks.reverse();e.clicks.reverse();
    expect(fitExample(e).apply).toBeTruthy();
  });
  it.each(['0','-1','NaN','Infinity'])('rejects invalid entry radius %s',entryFt=>{
    const e=example();e.options.entryFt=entryFt; expect(fitExample(e).apply).toBeNull();
  });
  it('rejects collinear and repeated circle picks',()=>{
    const e=example();e.clicks=[xy(0,0),xy(1,0),xy(2,0)];expect(fitExample(e).apply).toBeNull();
    e.clicks=[xy(0,0),xy(0,0),xy(1,1)];expect(fitExample(e).apply).toBeNull();
  });
  it('rejects narrow bulbs and oversized entries, but accepts a pick on a continuous straight run',()=>{
    const e=example();e.options.bulbFt='10';expect(fitExample(e).apply).toBeNull();
    e.options.bulbFt='';e.options.entryFt='10000';expect(fitExample(e).apply).toBeNull();
    e.options.entryFt='15'; e.doc.lines[e.picks[0].lineId].points.unshift(xy(-80,5));
    expect(fitExample(e).apply).toBeTruthy();
  });
  it('preserves arc metadata through export and commits the edit as one undo step',()=>{
    const e=example(true,true);
    const start={...initialEditorState,doc:e.doc,tool:'cul-de-sac' as const,culPicks:e.picks,culPoints:e.clicks,culOptions:e.options};
    const applied=editorReducer(start,{type:'apply-cul'});
    expect(applied.past).toHaveLength(1); expect(applied.dirty).toBe(true);
    const connector=applied.doc.lines[applied.selection.lineIds[1]];
    expect(connector.properties.corner_fit_arcs).toHaveLength(4);
    const exported=collectionsFromDocument(applied.doc).observed_road_edges!;
    expect(exported.features[0].properties!.corner_fit_arcs).toHaveLength(4);
    const undone=editorReducer(applied,{type:'undo'});expect(drawing(undone.doc)).toEqual(drawing(e.doc));
    expect(drawing(editorReducer(undone,{type:'redo'}).doc)).toEqual(drawing(applied.doc));
  });
});


describe('Editing a created cul-de-sac',()=>{
  function created(){
    const e=example(true,true);
    const result=fitExample(e).apply!();
    const id=result.selected[1];
    return {e,result,id,state:{...initialEditorState,doc:result.doc,selection:{lineIds:[id],vertices:{}}}};
  }
  it('reopens after browser save/restore and updates the existing connector without duplicates',()=>{
    const {result,id,state}=created();
    const restored=JSON.parse(JSON.stringify(result.doc));
    let edit=editorReducer({...state,doc:restored},{type:'begin-cul-edit',id});
    expect(edit.tool).toBe('cul-de-sac');expect(edit.culEditingId).toBe(id);
    const before=edit.doc;
    edit=editorReducer(edit,{type:'cul-options',options:{...edit.culOptions,bulbFt:'55',entryFt:'12',exitFt:'18'}});
    expect(edit.doc).toBe(before); // All parameter changes remain a preview until Update.
    const applied=editorReducer(edit,{type:'apply-cul'});
    expect(applied.doc.order).toEqual(before.order);
    expect(applied.doc.nextId).toBe(before.nextId);
    expect(applied.doc.lines[id].properties.bulb_radius_ft).toBeCloseTo(55,8);
    expect(applied.doc.lines[id].properties.exit_radius_ft).toBe(18);
    expect(culDeSacEdit(applied.doc,id)).toBeTruthy();
    expect(drawing(editorReducer(applied,{type:'undo'}).doc)).toEqual(drawing(before));
    expect(drawing(editorReducer(editorReducer(applied,{type:'undo'}),{type:'redo'}).doc)).toEqual(drawing(applied.doc));
    expect(applied.doc.lines[id].properties.corner_fit_arcs).toHaveLength(4);
  });
  it('cancels a centre adjustment without changing geometry',()=>{
    const {state,id}=created();
    let edit=editorReducer(state,{type:'begin-cul-edit',id});
    const fit=fitCulDeSac(edit.doc,edit.culPicks,edit.culPoints,edit.culOptions,id);
    const local=localFrame(fit.center!);
    edit=editorReducer(edit,{type:'cul-move-center',point:local.toLngLat(0.1524,0)});
    expect(edit.culPoints).not.toEqual(state.culPoints);
    const cancelled=editorReducer(edit,{type:'set-tool',tool:'select'});
    expect(cancelled.doc).toBe(state.doc);expect(cancelled.past).toHaveLength(0);
    expect(cancelled.culEditingId).toBeNull();
  });
  it('moves the centre accurately and keeps both source joins attached',()=>{
    const {state,id}=created();
    let edit=editorReducer(state,{type:'begin-cul-edit',id});
    const start=fitCulDeSac(edit.doc,edit.culPicks,edit.culPoints,edit.culOptions,id);
    const local=localFrame(start.center!);
    edit=editorReducer(edit,{type:'cul-move-center',point:local.toLngLat(0.1524,0.1)});
    const moved=fitCulDeSac(edit.doc,edit.culPicks,edit.culPoints,edit.culOptions,id);
    const [east,north]=local.toLocal(moved.center!);
    expect(east).toBeCloseTo(0.1524,4);expect(north).toBeCloseTo(0.1,4);
    const applied=editorReducer(edit,{type:'apply-cul'});
    const connector=applied.doc.lines[id];
    expect(connector.points[0]).toEqual(applied.doc.lines[edit.culPicks[0].lineId].points.at(-1));
    expect(connector.points.at(-1)).toEqual(applied.doc.lines[edit.culPicks[1].lineId].points[0]);
  });
  it('places handles on an overridden radius and refits when a handle moves',()=>{
    const e=example();const options={...e.options,bulbFt:'60'};
    const fit=fitCulDeSac(e.doc,e.picks,e.clicks,options);
    for(const point of fit.bulbPoints)
      expect(Math.hypot(...localFrame(fit.center!).toLocal(point))).toBeCloseTo(60*0.3048,4);
    const state={...initialEditorState,doc:e.doc,tool:'cul-de-sac' as const,culPicks:e.picks,culPoints:e.clicks,culOptions:options};
    const moved=editorReducer(state,{type:'cul-move-point',index:1,point:xy(20,0)});
    expect(moved.culOptions.bulbFt).toBe('');
    expect(moved.culPoints[0]).toEqual(fit.bulbPoints[0]);
    expect(moved.doc).toBe(e.doc);
  });
  it('retains drag controls for a valid circle whose joins are temporarily invalid',()=>{
    const e=example();const fit=fitCulDeSac(e.doc,e.picks,e.clicks,{bulbFt:'10',entryFt:'15'});
    expect(fit.apply).toBeNull();expect(fit.center).toBeTruthy();expect(fit.bulbPoints).toHaveLength(3);
  });
  it('recovers cul-de-sacs made before recipes were saved',()=>{
    const {result,id}=created();
    delete result.doc.lines[id].properties.cul_de_sac;
    const recovered=culDeSacEdit(result.doc,id);
    expect(recovered).toBeTruthy();
    expect(fitCulDeSac(result.doc,recovered!.picks,recovered!.clicks,recovered!.options,id).apply).toBeTruthy();
  });
  it('refuses to overwrite independently edited source edges or a modified connector',()=>{
    const {result,id,state}=created();
    const sourceId=result.selected[0];
    const changed=JSON.parse(JSON.stringify(result.doc));
    changed.lines[sourceId].points[0][0]+=0.001;
    expect(culDeSacEdit(changed,id)).toBeNull();
    expect(editorReducer({...state,doc:changed},{type:'begin-cul-edit',id}).tool).toBe('select');
    const edited=JSON.parse(JSON.stringify(result.doc));
    edited.lines[id].points[4][0]+=0.001;
    expect(culDeSacEdit(edited,id)).toBeNull();
    const missing=JSON.parse(JSON.stringify(result.doc));
    delete missing.lines[sourceId];expect(culDeSacEdit(missing,id)).toBeNull();
  });
  it('supports repeated updates without losing the construction recipe',()=>{
    const {state,id}=created();
    let current=state;
    for(const radius of ['52','48','55']){
      const edit=editorReducer(current,{type:'begin-cul-edit',id});
      current=editorReducer(editorReducer(edit,{type:'cul-options',options:{...edit.culOptions,bulbFt:radius}}),{type:'apply-cul'});
      expect(current.doc.lines[id].properties.bulb_radius_ft).toBeCloseTo(Number(radius),8);
      expect(current.doc.order).toHaveLength(3);
      expect(culDeSacEdit(current.doc,id)).toBeTruthy();
    }
  });
});


describe('Real-image cul-de-sac approaches',()=>{
  function dense(westbound=false){
    const sign=westbound?-1:1;
    const at=(x:number,y:number)=>xy(x*sign,y);
    const upper=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[-40,-20,-10,-6,-3,0].map(x=>at(x,3)),manual:false,properties:{}});
    const lower=addLine(upper.doc,{layer:'plat_boc_edges',points:[0,-3,-6,-10,-20,-40].map(x=>at(x,-3)),manual:false,properties:{}});
    return {doc:lower.doc,picks:[{lineId:upper.id,segment:4,point:at(-2,3)},{lineId:lower.id,segment:0,point:at(-2,-3)}],
      clicks:[at(0,8),at(8,0),at(0,-8)],options:{bulbFt:'',entryFt:'15',exitFt:''}};
  }
  it.each([false,true])('trims a dense straight approach for either road direction: westbound=%s',westbound=>{
    const e=dense(westbound);
    const fit=fitCulDeSac(e.doc,e.picks,e.clicks,e.options);
    expect(fit.error).toBe('');
    const result=fit.apply!();
    const upper=result.doc.lines[e.picks[0].lineId];
    const lower=result.doc.lines[e.picks[1].lineId];
    const connector=result.doc.lines[result.selected[1]];
    expect(upper.points.length).toBeLessThan(e.doc.lines[e.picks[0].lineId].points.length);
    expect(connector.points[0]).toEqual(upper.points.at(-1));
    expect(connector.points.at(-1)).toEqual(lower.points[0]);
    expect(upper.points[0]).toEqual(e.doc.lines[e.picks[0].lineId].points[0]);
    expect(culDeSacEdit(result.doc,result.selected[1])).toBeTruthy();
  });
  it('accepts a click on an interior segment of the same straight approach',()=>{
    const e=dense();e.picks[0].segment=2;
    expect(fitCulDeSac(e.doc,e.picks,e.clicks,e.options).apply).toBeTruthy();
  });
  it('uses the terminal approach when the picked segment is before a bend, keeping the bend intact',()=>{
    const e=dense();
    const line=e.doc.lines[e.picks[0].lineId];
    line.points=[xy(-40,10),xy(-10,3),xy(-6,3),xy(0,3)];
    e.picks[0].segment=0;
    const fit=fitCulDeSac(e.doc,e.picks,e.clicks,{...e.options,entryFt:''});
    expect(fit.error).toBe('');expect(fit.apply).toBeTruthy();
    expect(fit.approachNotes[0]).toContain('terminal straight approach');
    const result=fit.apply!();
    expect(result.doc.lines[line.id].points.slice(0,2)).toEqual(line.points.slice(0,2));
    const connector=result.doc.lines[result.selected[1]];
    expect(connector.points[0]).toEqual(result.doc.lines[line.id].points.at(-1));
    expect(culDeSacEdit(result.doc,connector.id)).not.toBeNull();
  });
  it.each([false,true])('fits a rotated bent approach without redrawing its previous bend, reversed=%s',reverse=>{
    const e=dense();
    const source=e.doc.lines[e.picks[0].lineId];
    source.points=[xy(-40,10),xy(-15,3),xy(-6,3),xy(0,3)];
    e.picks[0].segment=0;
    if(reverse){source.points.reverse();e.picks[0].segment=source.points.length-2;}
    const angle=Math.PI/6;
    const rotate=(point:import('../../../shared/types/geo').LngLat)=>{
      const [x,y]=frame.toLocal(point);return xy(x*Math.cos(angle)-y*Math.sin(angle),x*Math.sin(angle)+y*Math.cos(angle));
    };
    for(const line of Object.values(e.doc.lines))line.points=line.points.map(rotate);
    e.clicks=e.clicks.map(rotate);e.picks=e.picks.map(p=>({...p,point:rotate(p.point)}));
    const before=[...source.points];
    const fit=fitCulDeSac(e.doc,e.picks,e.clicks,e.options);
    expect(fit.error).toBe('');
    expect(fit.entryRadiusFt).toBeCloseTo(15,5);
    const result=fit.apply!(),kept=result.doc.lines[source.id].points;
    expect(reverse?kept.slice(-2):kept.slice(0,2)).toEqual(reverse?before.slice(-2):before.slice(0,2));
    expect(source.points).toEqual(before);
  });
  it('automatically selects a feasible smaller join instead of requiring trial and error',()=>{
    const e=dense();
    e.doc.lines[e.picks[0].lineId].points=[xy(-8,3),xy(-3,3),xy(0,3)];
    e.picks[0].segment=1;
    const manual=fitCulDeSac(e.doc,e.picks,e.clicks,e.options);
    expect(manual.apply).toBeNull();expect(manual.error).toContain('Auto fit');
    const auto=fitCulDeSac(e.doc,e.picks,e.clicks,{bulbFt:'',entryFt:'',exitFt:''});
    expect(auto.error).toBe('');
    expect(auto.entryRadiusFt).toBeGreaterThan(0);
    expect(auto.entryRadiusFt).toBeLessThan(15);
    expect(auto.exitRadiusFt).toBeGreaterThan(auto.entryRadiusFt);
    expect(auto.apply!().doc.lines[auto.apply!().selected[1]].properties.entry_radius_ft).toBeCloseTo(auto.entryRadiusFt,6);
  });
  it('distinguishes an incorrectly picked centreline from insufficient approach length',()=>{
    const e=dense();e.doc.lines[e.picks[0].lineId].points=[xy(-40,0),xy(0,0)];e.picks[0].segment=0;
    const centre=fitCulDeSac(e.doc,e.picks,e.clicks,e.options);
    expect(centre.error).toContain('centreline');
    const short=dense();
    short.doc.lines[short.picks[0].lineId].points=[xy(-4,3),xy(0,3)];short.picks[0].segment=0;
    const fit=fitCulDeSac(short.doc,short.picks,short.clicks,{bulbFt:'',entryFt:''});
    expect(fit.apply).toBeNull();expect(fit.error).toContain('not enough straight approach');
  });
  it('fits an uneven approach with independent automatic entry and exit radii',()=>{
    const e=dense();
    e.doc.lines[e.picks[0].lineId].points=[xy(-10,3),xy(-3,3),xy(0,3)];e.picks[0].segment=1;
    const fit=fitCulDeSac(e.doc,e.picks,e.clicks,{bulbFt:'',entryFt:''});
    expect(fit.apply).toBeTruthy();
    const applied=fit.apply!();
    const saved=culDeSacEdit(applied.doc,applied.selected[1])!;
    const reopened=fitCulDeSac(applied.doc,saved.picks,saved.clicks,saved.options,applied.selected[1]);
    expect(reopened.apply).toBeTruthy();
  });
});


describe('Minimal connected cul-de-sac controls',()=>{
  function created(){
    const e=example(true,true), result=fitExample(e).apply!();
    return {e,result,id:result.selected[1]};
  }
  it('shows sparse local controls on source and connector selections regardless of sample count',()=>{
    const {result,id}=created();
    expect(result.doc.lines[id].points.length).toBeGreaterThan(100);
    for(const selected of [[id],[result.selected[0]],[result.selected[2]],result.selected]){
      const selection={lineIds:selected,vertices:{}};
      expect(selectedCulDeSac(result.doc,selected)).toBe(id);
      expect(countHandles(result.doc,selection)).toBeGreaterThanOrEqual(3);
      expect(countHandles(result.doc,selection)).toBeLessThanOrEqual(12);
    }
    const boxSelection={lineIds:[],vertices:{[id]:result.doc.lines[id].points.map((_,i)=>i)}};
    expect(countHandles(result.doc,boxSelection)).toBe(8);
  });
  it('does not expose hundreds of sample handles after an arc has been damaged',()=>{
    const {result,id}=created();
    const broken=JSON.parse(JSON.stringify(result.doc));
    broken.lines[id].points[8][0]+=0.00001;
    expect(culDeSacEdit(broken,id)).toBeNull();
    expect(culDeSacOwners(broken).has(id)).toBe(true);
    expect(countHandles(broken,{lineIds:[id],vertices:{}})).toBe(8);
  });
  it('prevents raw vertex edits and smoothing from separating a managed join',()=>{
    const {result,id}=created();
    const state={...initialEditorState,doc:result.doc,selection:{lineIds:[id],vertices:{}}};
    for(const action of [
      {type:'translate' as const,vertices:{[id]:[3],[result.selected[0]]:[0]},dLng:0.001,dLat:0.001},
      {type:'insert-vertex' as const,lineId:id,after:3,point:xy(1,1)},
      {type:'delete-vertex' as const,lineId:id,index:3},
      {type:'smooth-selection' as const},
    ]){
      expect(editorReducer(state,action).doc).toBe(state.doc);
    }
  });
  it('reconnects a saved circle to currently edited source roads through an explicit preview',()=>{
    const {result,id}=created();
    const broken=JSON.parse(JSON.stringify(result.doc));
    const source=broken.lines[result.selected[0]];
    source.points[source.points.length-1][0]+=0.00003;
    broken.lines[id].points[8][0]+=0.00001;
    const state={...initialEditorState,doc:broken,selection:{lineIds:[id],vertices:{}}};
    expect(culDeSacEdit(broken,id)).toBeNull();
    expect(culDeSacEdit(broken,id,true)).toBeTruthy();
    const preview=editorReducer(state,{type:'begin-cul-repair',id});
    expect(preview.doc).toBe(broken);expect(preview.culRepairing).toBe(true);
    const fit=fitCulDeSac(preview.doc,preview.culPicks,preview.culPoints,preview.culOptions,id,true);
    expect(fit.error).toBe('');
    const updated=editorReducer(preview,{type:'apply-cul'});
    expect(updated.doc.order).toEqual(broken.order);
    expect(updated.past).toHaveLength(1);
    expect(culDeSacEdit(updated.doc,id)).toBeTruthy();
    const connector=updated.doc.lines[id];
    expect(connector.points[0]).toEqual(updated.doc.lines[result.selected[0]].points.at(-1));
    expect(connector.points.at(-1)).toEqual(updated.doc.lines[result.selected[2]].points[0]);
    expect(drawing(editorReducer(updated,{type:'undo'}).doc)).toEqual(drawing(broken));
  });
  it('cancel leaves pre-existing manual edits intact while refitting',()=>{
    const {result,id}=created();
    const broken=JSON.parse(JSON.stringify(result.doc));
    broken.lines[id].points[8][0]+=0.00001;
    const state={...initialEditorState,doc:broken};
    const preview=editorReducer(state,{type:'begin-cul-repair',id});
    const cancelled=editorReducer(preview,{type:'set-tool',tool:'select'});
    expect(cancelled.doc).toBe(broken);
    expect(cancelled.past).toHaveLength(0);
    expect(cancelled.culRepairing).toBe(false);
  });
  it('keeps ordinary road vertex editing available',()=>{
    const {result}=created();
    const added=addLine(result.doc,{layer:'observed_road_edges',points:[xy(20,20),xy(30,20)],properties:{},manual:true});
    const state={...initialEditorState,doc:added.doc};
    const edited=editorReducer(state,{type:'translate',vertices:{[added.id]:[0]},dLng:0.00001,dLat:0});
    expect(edited.doc.lines[added.id].points[0]).not.toEqual(state.doc.lines[added.id].points[0]);
    expect(edited.doc.lines[result.selected[1]]).toBe(state.doc.lines[result.selected[1]]);
  });
});


it('box selection selects the construction rather than all its curve samples',()=>{
  const e=example(),result=fitExample(e).apply!(),id=result.selected[1];
  const state={...initialEditorState,doc:result.doc};
  const selected=editorReducer(state,{type:'select-vertices',vertices:{[id]:result.doc.lines[id].points.map((_,i)=>i)},additive:false});
  expect(selected.selection.lineIds).toEqual([id]);
  expect(selected.selection.vertices).toEqual({});
  expect(countHandles(result.doc,selected.selection)).toBe(8);
});

describe('undo and redo of cul-de-sac picks',()=>{
  const edges=()=>{
    const f=localFrame([-87,42]);
    const a=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[f.toLngLat(-60,5),f.toLngLat(0,5)],properties:{},manual:false});
    const b=addLine(a.doc,{layer:'plat_boc_edges',points:[f.toLngLat(-60,-5),f.toLngLat(0,-5)],properties:{},manual:false});
    const run=(state:ReturnType<typeof editorReducer>,...actions:Parameters<typeof editorReducer>[1][])=>actions.reduce(editorReducer,state);
    const picked=run({...initialEditorState,doc:b.doc},{type:'set-tool',tool:'cul-de-sac'},
      {type:'cul-pick',pick:{lineId:a.id,segment:0,point:f.toLngLat(-5,5)}},{type:'cul-pick',pick:{lineId:b.id,segment:0,point:f.toLngLat(-5,-5)}},
      {type:'cul-point',point:f.toLngLat(0,15)});
    return {f,run,picked};
  };
  it('brings every pick back in order',()=>{
    const {run,picked}=edges(),back={type:'cul-back'} as const,redo={type:'cul-redo'} as const;
    const empty=run(picked,back,back,back);
    expect(empty.culPicks).toHaveLength(0);expect(empty.culPoints).toHaveLength(0);
    const again=run(empty,redo,redo,redo);
    expect(again.culPicks).toEqual(picked.culPicks);expect(again.culPoints).toEqual(picked.culPoints);
    expect(run(again,redo)).toBe(again);
  });
  it('forgets them after a new pick or another tool',()=>{
    const {f,run,picked}=edges();
    expect(run(picked,{type:'cul-back'},{type:'cul-point',point:f.toLngLat(1,15)}).culUndone).toHaveLength(0);
    expect(run(picked,{type:'cul-back'},{type:'set-tool',tool:'select'}).culUndone).toHaveLength(0);
  });
});
