import { describe,it,expect } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { addLine,emptyDocument } from './document-ops';
import { redrawEdgeSection } from './edge-redraw';
import { edgePath,localEdgeControls } from './local-edge-edit';
import { editorReducer,initialEditorState } from '../state/editor-reducer';
import { collectionsFromDocument } from './features';
import { drawing } from './test-drawing';
const f=localFrame([-87,42]),xy=f.toLngLat;
function example(){
  const a=addLine(emptyDocument(),{layer:'observed_road_edges',points:[xy(0,0),xy(10,0),xy(20,0),xy(30,0)],properties:{name:'Keep this layer'},manual:true});
  const b=addLine(a.doc,{layer:'observed_road_edges',points:[xy(30,0),xy(40,0)],properties:{},manual:true});
  return {doc:b.doc,id:a.id,other:b.id};
}
describe('Redraw an existing edge section',()=>{
  it('replaces just the selected section without a duplicate feature',()=>{
    const {doc,id,other}=example();
    const trace={id,start:5,end:25,points:[xy(5,0),xy(10,3),xy(20,3)],smooth:false};
    const next=redrawEdgeSection(doc,trace);
    expect(next.order).toEqual(doc.order);expect(next.nextId).toBe(doc.nextId);
    expect(next.lines[id].layer).toBe(doc.lines[id].layer);
    expect(next.lines[id].properties.name).toBe('Keep this layer');
    expect(next.lines[id].points).toContainEqual(xy(10,3));
    expect(next.lines[id].points).toContainEqual(xy(20,3));
    expect(next.lines[id].points[0]).toEqual(doc.lines[id].points[0]);
    expect(next.lines[id].points.at(-1)).toEqual(doc.lines[id].points.at(-1));
    expect(next.lines[other]).toBe(doc.lines[other]);
  });
  it('supports tracing the section in reverse order',()=>{
    const {doc,id}=example();
    const forward=redrawEdgeSection(doc,{id,start:5,end:25,points:[xy(5,0),xy(10,3),xy(20,3)],smooth:false});
    const reverse=redrawEdgeSection(doc,{id,start:25,end:5,points:[xy(25,0),xy(20,3),xy(10,3)],smooth:false});
    expect(reverse.lines[id].points).toEqual(forward.lines[id].points);
  });
  it('smooths only when requested and retains every chosen trace point',()=>{
    const {doc,id}=example(),controls=[xy(0,0),xy(10,3),xy(20,2)];
    const next=redrawEdgeSection(doc,{id,start:0,end:edgePath(doc.lines[id]).total,points:controls,smooth:true});
    expect(next.lines[id].points.length).toBeGreaterThan(controls.length);
    for(const p of controls) expect(next.lines[id].points).toContainEqual(p);
    expect(next.lines[id].points.at(-1)).toEqual(doc.lines[id].points.at(-1));
  });
  it('keeps picking and cancellation as a preview, then commits one undo step',()=>{
    const {doc,id}=example(),state={...initialEditorState,doc};
    let trace=editorReducer(state,{type:'begin-edge-trace',id});
    trace=editorReducer(trace,{type:'trace-edge-point',point:xy(5,0)});
    trace=editorReducer(trace,{type:'trace-edge-point',point:xy(25,0)});
    trace=editorReducer(trace,{type:'trace-edge-point',point:xy(10,3)});
    expect(trace.doc).toBe(doc);expect(trace.past).toHaveLength(0);
    expect(editorReducer(trace,{type:'set-tool',tool:'select'}).doc).toBe(doc);
    const finished=editorReducer(trace,{type:'finish-edge-trace'});
    expect(finished.tool).toBe('select');expect(finished.edgeTrace).toBeNull();
    expect(finished.past).toHaveLength(1);
    const undo=editorReducer(finished,{type:'undo'});expect(drawing(undo.doc)).toEqual(drawing(doc));
    expect(drawing(editorReducer(undo,{type:'redo'}).doc)).toEqual(drawing(finished.doc));
    const features=collectionsFromDocument(finished.doc).observed_road_edges!.features;
    expect(features[0].geometry.coordinates).toEqual(finished.doc.lines[id].points);
  });
  it('lets the engineer choose the whole edge and undo the last trace pick',()=>{
    const {doc,id}=example();
    let state=editorReducer({...initialEditorState,doc},{type:'begin-edge-trace',id});
    state=editorReducer(state,{type:'trace-whole-edge'});
    expect(state.edgeTrace!.start).toBe(0);
    expect(state.edgeTrace!.end).toBeCloseTo(30,5);
    state=editorReducer(state,{type:'trace-edge-point',point:xy(15,2)});
    expect(state.edgeTrace!.points).toHaveLength(2);
    state=editorReducer(state,{type:'trace-edge-undo'});
    expect(state.edgeTrace!.points).toHaveLength(1);
    expect(editorReducer(state,{type:'finish-edge-trace'}).doc).toBe(doc);
    expect(localEdgeControls(doc.lines[id]).length).toBeLessThan(10);
  });
});
