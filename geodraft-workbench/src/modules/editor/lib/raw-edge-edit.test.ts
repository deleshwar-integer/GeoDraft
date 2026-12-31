import { describe,it,expect } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { addLine,emptyDocument } from './document-ops';
import { fitCulDeSac } from './cul-de-sac';
import { moveRawEdgeVertices } from './raw-edge-edit';
import { editorReducer,initialEditorState } from '../state/editor-reducer';
import { drawing } from './test-drawing';
const xy=localFrame([-87,42]).toLngLat;
function fixture(){
  const a=addLine(emptyDocument(),{layer:'observed_road_edges',points:[xy(-40,5),xy(0,5)],properties:{},manual:true});
  const b=addLine(a.doc,{layer:'observed_road_edges',points:[xy(0,-5),xy(-40,-5)],properties:{},manual:true});
  const result=fitCulDeSac(b.doc,[{lineId:a.id,segment:0,point:xy(-2,5)},{lineId:b.id,segment:0,point:xy(-2,-5)}],
    [xy(0,15),xy(15,0),xy(0,-15)],{bulbFt:'',entryFt:''}).apply!();
  return {doc:result.doc,id:result.selected[1],a:a.id,b:b.id};
}
describe('Optional original vertex editing',()=>{
  it('moves one interior vertex while other samples stay fixed',()=>{
    const {doc,id}=fixture(),before=doc.lines[id].points;
    const next=moveRawEdgeVertices(doc,{[id]:[25]},0.000001,0.000001);
    expect(next.lines[id].points.filter((p,i)=>p[0]!==before[i][0]||p[1]!==before[i][1])).toHaveLength(1);
    expect(next.order).toEqual(doc.order);
  });
  it('moves a shared source/bulb join to exactly the same snapped point',()=>{
    const {doc,id,a,b}=fixture(),target=xy(-15,6);
    const next=moveRawEdgeVertices(doc,{[id]:[0]},0.000001,0.000001,{lineId:id,index:0,point:target});
    expect(next.lines[id].points[0]).toEqual(target);
    expect(next.lines[a].points.at(-1)).toEqual(target);
    expect(next.lines[b]).toBe(doc.lines[b]);
  });
  it('selects a real vertex and keeps the move undoable',()=>{
    const {doc,id}=fixture();
    const state=editorReducer({...initialEditorState,doc},{type:'set-vertex-points',visible:true});
    const selected=editorReducer(state,{type:'select-vertex',lineId:id,index:25,additive:false});
    expect(selected.tool).toBe('select');expect(selected.selection.vertices[id]).toEqual([25]);
    const next=editorReducer(selected,{type:'translate',vertices:{[id]:[25]},dLng:0.000001,dLat:0});
    expect(next.past).toHaveLength(1);expect(drawing(editorReducer(next,{type:'undo'}).doc)).toEqual(drawing(doc));
    expect(editorReducer(next,{type:'set-vertex-points',visible:false}).showVertexPoints).toBe(false);
  });
  it('repeated zoom commands do not change the drawing or history',()=>{
    const {doc}=fixture(),state={...initialEditorState,doc};
    const next=editorReducer(editorReducer(state,{type:'editor-map-view',kind:'in'}),{type:'editor-map-view',kind:'in'});
    expect(next.mapViewRequest!.serial).toBe(2);expect(next.doc).toBe(doc);expect(next.past).toHaveLength(0);
  });
});


describe('Explicit and persistent vertex mode',()=>{
  it('preserves the chosen black mode when a run is opened again',()=>{
    const {doc}=fixture();
    const state={...initialEditorState,doc,showVertexPoints:true};
    const opened=editorReducer(state,{type:'begin',drawingId:'b'.repeat(32),draft:{doc,savedAt:new Date().toISOString()}});
    expect(opened.showVertexPoints).toBe(true);
    expect(opened.doc).toBe(doc);
  });
  it('selecting black points leaves an approach-edit session and cannot retain green-only creation mode',()=>{
    const {doc,id}=fixture();
    const state={...initialEditorState,doc,tool:'cul-de-sac' as const,culEditApproaches:true,culEditingId:id};
    const black=editorReducer(state,{type:'set-vertex-points',visible:true});
    expect(black.tool).toBe('select');
    expect(black.showVertexPoints).toBe(true);
    expect(black.culEditApproaches).toBe(false);
    expect(black.culEditingId).toBeNull();
    const green=editorReducer(black,{type:'set-vertex-points',visible:false});
    expect(green.showVertexPoints).toBe(false);
    expect(green.doc).toBe(doc);
  });
});
