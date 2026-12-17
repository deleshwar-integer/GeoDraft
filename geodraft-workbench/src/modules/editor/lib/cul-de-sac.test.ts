import { describe,it,expect } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { culDeSacEdit, fitCulDeSac } from './cul-de-sac';
import { addLine,emptyDocument } from './document-ops';
import { editorReducer,initialEditorState } from '../state/editor-reducer';
import { collectionsFromDocument } from './features';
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
  it('rejects narrow bulbs, oversized entries and interior segment picks',()=>{
    const e=example();e.options.bulbFt='10';expect(fitExample(e).apply).toBeNull();
    e.options.bulbFt='';e.options.entryFt='10000';expect(fitExample(e).apply).toBeNull();
    e.options.entryFt='15'; e.doc.lines[e.picks[0].lineId].points.unshift(xy(-80,5));
    expect(fitExample(e).apply).toBeNull();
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
    const undone=editorReducer(applied,{type:'undo'});expect(undone.doc).toBe(e.doc);
    expect(editorReducer(undone,{type:'redo'}).doc).toBe(applied.doc);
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
    expect(editorReducer(applied,{type:'undo'}).doc).toBe(before);
    expect(editorReducer(editorReducer(applied,{type:'undo'}),{type:'redo'}).doc).toBe(applied.doc);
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
