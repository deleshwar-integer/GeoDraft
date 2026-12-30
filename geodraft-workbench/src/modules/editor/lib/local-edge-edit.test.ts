import { automaticEdgeDetails,deformAutomaticDetail } from './local-edge-edit';
import { describe,it,expect } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { addLine,emptyDocument } from './document-ops';
import { fitCulDeSac } from './cul-de-sac';
import { localEdgeControls,deformLocalEdge,addLocalEdgeControl,localDetailControls,deformEdgeDetail,smoothLocalEdge } from './local-edge-edit';
import { editorReducer,initialEditorState } from '../state/editor-reducer';
import { collectionsFromDocument } from './features';
import { drawing } from './test-drawing';
const frame=localFrame([-87,42]),xy=frame.toLngLat;
function created(){
  const a=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[xy(-60,5),xy(-40,5),xy(0,5)],properties:{},manual:false});
  const b=addLine(a.doc,{layer:'plat_boc_edges',points:[xy(0,-5),xy(-40,-5),xy(-60,-5)],properties:{},manual:false});
  const fit=fitCulDeSac(b.doc,[{lineId:a.id,segment:1,point:xy(-2,5)},{lineId:b.id,segment:0,point:xy(-2,-5)}],
    [xy(0,15),xy(15,0),xy(0,-15)],{bulbFt:'',entryFt:''});
  const result=fit.apply!();
  return {doc:result.doc,id:result.selected[1],a:a.id,b:b.id};
}
function shift(point:[number,number],x:number,y:number){
  const f=localFrame(point);return f.toLngLat(x,y);
}
describe('Local square edge editing',()=>{
  it('moves a local span while every sample outside its neighbouring controls stays fixed',()=>{
    const {doc,id,a,b}=created(),line=doc.lines[id],controls=localEdgeControls(line);
    const selected=3,target=shift(controls[selected].point,0.3,0.7);
    const next=deformLocalEdge(doc,id,controls[selected].distance,target);
    expect(next.lines[id].points).toContainEqual(target);
    expect(next.lines[a]).toBe(doc.lines[a]);expect(next.lines[b]).toBe(doc.lines[b]);
    const f=localFrame(line.points[0]);
    let distance=0;
    for(let i=0;i<line.points.length;i++){
      if(i){const prev=f.toLocal(line.points[i-1]),p=f.toLocal(line.points[i]);distance+=Math.hypot(p[0]-prev[0],p[1]-prev[1]);}
      if(distance<controls[selected-1].distance-0.01||distance>controls[selected+1].distance+0.01)
        expect(next.lines[id].points).toContainEqual(line.points[i]);
    }
    expect(next.lines[id].points[0]).toEqual(line.points[0]);
    expect(next.lines[id].points.at(-1)).toEqual(line.points.at(-1));
    expect(localEdgeControls(next.lines[id]).map(c=>c.point)).toContainEqual(target);
  });
  it('updates the connected road endpoint exactly when the first bulb control moves',()=>{
    const {doc,id,a,b}=created(),controls=localEdgeControls(doc.lines[id]),target=shift(controls[0].point,0.4,0.6);
    const next=deformLocalEdge(doc,id,controls[0].distance,target);
    expect(next.lines[id].points[0]).toEqual(target);
    expect(next.lines[a].points.at(-1)).toEqual(target);
    expect(next.lines[a].points[0]).toEqual(doc.lines[a].points[0]);
    expect(next.lines[b]).toBe(doc.lines[b]);
    expect(next.lines[id].points.at(-1)).toEqual(doc.lines[id].points.at(-1));
  });
  it('keeps a reversed lower road connected when its join square moves',()=>{
    const {doc,id,b}=created(),controls=localEdgeControls(doc.lines[b]),target=shift(controls[0].point,0.2,-0.5);
    const next=deformLocalEdge(doc,b,controls[0].distance,target);
    expect(next.lines[b].points[0]).toEqual(target);
    expect(next.lines[id].points.at(-1)).toEqual(target);
    expect(next.lines[id].points[0]).toEqual(doc.lines[id].points[0]);
  });
  it('bends just the selected straight-road section without refitting the bulb',()=>{
    const {doc,id,a}=created(),controls=localEdgeControls(doc.lines[a]),target=shift(controls[1].point,0,1);
    const next=deformLocalEdge(doc,a,controls[1].distance,target);
    expect(next.lines[a].points).toContainEqual(target);
    expect(next.lines[a].points.length).toBeGreaterThan(doc.lines[a].points.length);
    expect(next.lines[a].points[0]).toEqual(doc.lines[a].points[0]);
    expect(next.lines[a].points.at(-1)).toEqual(doc.lines[a].points.at(-1));
    expect(next.lines[id]).toBe(doc.lines[id]);
  });
  it('supports finer density and a double-click control without changing the outline',()=>{
    const {doc,id}=created(),line=doc.lines[id];
    expect(localEdgeControls(line,5)).toHaveLength(5);expect(localEdgeControls(line,16)).toHaveLength(16);
    const c=localEdgeControls(line),p=shift(c[2].point,0.2,0.3);
    const next=addLocalEdgeControl(doc,id,p);
    expect(next.lines[id].points).toBe(line.points);
    expect(localEdgeControls(next.lines[id])).toHaveLength(9);
    expect(localEdgeControls(JSON.parse(JSON.stringify(next.lines[id])))).toHaveLength(9);
  });
  it('keeps local handles usable across repeated edits and JSON save/restore',()=>{
    const {doc,id}=created();let next=doc;
    for(let i=0;i<3;i++){
      const controls=localEdgeControls(next.lines[id]),c=controls[3],target=shift(c.point,0,0.2);
      next=deformLocalEdge(next,id,c.distance,target);
      next=JSON.parse(JSON.stringify(next));
      expect(localEdgeControls(next.lines[id])).toHaveLength(8);
      expect(localEdgeControls(next.lines[id])[3].point).toEqual(target);
    }
  });
  it('commits one undo step and exports the locally reshaped geometry',()=>{
    const {doc,id}=created(),c=localEdgeControls(doc.lines[id])[3];
    const state={...initialEditorState,doc,selection:{lineIds:[id],vertices:{}}};
    const next=editorReducer(state,{type:'local-edge-drag',id,distance:c.distance,point:shift(c.point,0,0.5)});
    expect(next.tool).toBe('select');expect(next.past).toHaveLength(1);
    const undo=editorReducer(next,{type:'undo'});expect(drawing(undo.doc)).toEqual(drawing(doc));
    expect(drawing(editorReducer(undo,{type:'redo'}).doc)).toEqual(drawing(next.doc));
    const exported=collectionsFromDocument(next.doc).plat_boc_edges!.features.find(f=>f.properties?.local_edge_edit);
    expect(exported?.geometry.coordinates).toEqual(next.doc.lines[id].points);
  });
  it('does not create duplicate controls or invalid coordinates',()=>{
    const {doc,id}=created(),c=localEdgeControls(doc.lines[id])[2];
    expect(addLocalEdgeControl(doc,id,c.point)).toBe(doc);
    expect(deformLocalEdge(doc,id,c.distance,[NaN,0])).toBe(doc);
    expect(deformLocalEdge(doc,id,c.distance,c.point)).toBe(doc);
  });
});


describe('Nearby fine-edit dots',()=>{
  it('offers at most three temporary points and does not change the green controls',()=>{
    const {doc,id}=created(),line=doc.lines[id],squares=localEdgeControls(line);
    const near=xy(15,0),dots=localDetailControls(line,near,1);
    expect(dots.length).toBeGreaterThan(0);expect(dots.length).toBeLessThanOrEqual(3);
    expect(localEdgeControls(line)).toEqual(squares);
    for(const dot of dots) expect(squares.every(c=>Math.abs(c.distance-dot.distance)>0.3)).toBe(true);
  });
  it('fine-adjusts a small area while green squares and distant samples stay fixed',()=>{
    const {doc,id,a,b}=created(),line=doc.lines[id],squares=localEdgeControls(line);
    const dot=localDetailControls(line,xy(15,0),0.8)[0],target=shift(dot.point,0.25,0);
    const next=deformEdgeDetail(doc,id,dot.point,target,dot.radius);
    expect(next).not.toBe(doc);
    expect(next.lines[id].points).toContainEqual(target);
    expect(localEdgeControls(next.lines[id]).map(c=>c.point)).toEqual(squares.map(c=>c.point));
    expect(next.lines[a]).toBe(doc.lines[a]);expect(next.lines[b]).toBe(doc.lines[b]);
    const reference=localFrame(dot.point);
    for(const p of line.points) if(Math.hypot(...reference.toLocal(p))>2)
      expect(next.lines[id].points).toContainEqual(p);
    expect(next.lines[id].points[0]).toEqual(line.points[0]);
    expect(next.lines[id].points.at(-1)).toEqual(line.points.at(-1));
  });
  it('does not accumulate extra permanent square controls over repeated detail edits',()=>{
    const {doc,id}=created();let current=doc;
    for(let i=0;i<4;i++){
      const dot=localDetailControls(current.lines[id],xy(15,0),0.5)[0];
      current=deformEdgeDetail(current,id,dot.point,shift(dot.point,0.05,0),dot.radius);
      expect(localEdgeControls(current.lines[id])).toHaveLength(8);
    }
  });
  it('commits a fine edit in one undo step and allows hiding detail points',()=>{
    const {doc,id}=created(),dot=localDetailControls(doc.lines[id],xy(15,0),0.6)[0];
    const state={...initialEditorState,doc};
    const next=editorReducer(state,{type:'local-edge-detail-drag',id,from:dot.point,point:shift(dot.point,0.1,0),radius:dot.radius});
    expect(next.past).toHaveLength(1);
    expect(drawing(editorReducer(next,{type:'undo'}).doc)).toEqual(drawing(doc));
    expect(editorReducer(next,{type:'set-local-detail',visible:false}).showLocalDetail).toBe(false);
  });
});


describe('Smooth square editing and early approach controls',()=>{
  it('removes a narrow old spike while preserving green controls and connections',()=>{
    const {doc,id}=created();
    const controls=localEdgeControls(doc.lines[id]);
    const damaged=JSON.parse(JSON.stringify(doc));
    damaged.lines[id].properties.local_edge_controls=controls.map(c=>c.point);
    damaged.lines[id].properties.local_edge_control_count=8;
    const points=damaged.lines[id].points;
    points.splice(30,0,shift(points[30],2,0));
    function turn(pts:[number,number][]){
      const frame=localFrame(pts[0]),xy=pts.map(frame.toLocal);
      let total=0;
      for(let i=1;i<xy.length-1;i++){
        const a=[xy[i][0]-xy[i-1][0],xy[i][1]-xy[i-1][1]];
        const b=[xy[i+1][0]-xy[i][0],xy[i+1][1]-xy[i][1]];
        if(Math.hypot(...a)>1e-7&&Math.hypot(...b)>1e-7) total+=Math.abs(Math.atan2(a[0]*b[1]-a[1]*b[0],a[0]*b[0]+a[1]*b[1]));
      }return total;
    }
    const smooth=smoothLocalEdge(damaged,id);
    expect(turn(smooth.lines[id].points)).toBeLessThan(turn(points));
    for(const c of controls) expect(smooth.lines[id].points).toContainEqual(c.point);
    expect(smooth.lines[id].points[0]).toEqual(doc.lines[id].points[0]);
    expect(smooth.lines[id].points.at(-1)).toEqual(doc.lines[id].points.at(-1));
  });
  it('enables square editing after the first edge pick, pauses bulb picking and supports Undo',()=>{
    const a=addLine(emptyDocument(),{layer:'road_left_edges',points:[xy(0,0),xy(10,0)],properties:{},manual:false});
    let state=editorReducer({...initialEditorState,doc:a.doc},{type:'set-tool',tool:'cul-de-sac'});
    state=editorReducer(state,{type:'cul-pick',pick:{lineId:a.id,segment:0,point:xy(8,0)}});
    state=editorReducer(state,{type:'set-cul-approach-edit',enabled:true});
    expect(state.culEditApproaches).toBe(true);
    const c=localEdgeControls(state.doc.lines[a.id])[1];
    const moved=editorReducer(state,{type:'local-edge-drag',id:a.id,distance:c.distance,point:shift(c.point,0,1)});
    expect(moved.doc).not.toBe(a.doc);
    expect(moved.doc.lines[a.id].points[0]).toEqual(a.doc.lines[a.id].points[0]);
    expect(moved.doc.lines[a.id].points.at(-1)).toEqual(a.doc.lines[a.id].points.at(-1));
    expect(editorReducer(moved,{type:'cul-point',point:xy(1,1)}).culPoints).toHaveLength(0);
    const undo=editorReducer(moved,{type:'undo'});
    expect(drawing(undo.doc)).toEqual(drawing(a.doc));expect(undo.culPicks[0].segment).toBeLessThan(a.doc.lines[a.id].points.length-1);
    expect(editorReducer(moved,{type:'set-cul-approach-edit',enabled:false}).culEditApproaches).toBe(false);
  });
  it('does not leave creation stuck if its last picked edge is removed',()=>{
    const {doc,a}=created();
    let state={...initialEditorState,doc,tool:'cul-de-sac' as const,culPicks:[{lineId:a,segment:0,point:doc.lines[a].points[0]}],culEditApproaches:true};
    const next=editorReducer(state,{type:'cul-back'});
    expect(next.culPicks).toHaveLength(0);expect(next.culEditApproaches).toBe(false);
  });
});


describe('Automatic spaced points between square anchors',()=>{
  const project=(scale:number)=>(p:[number,number]):[number,number]=>{
    const xy=frame.toLocal(p);return [xy[0]*scale,xy[1]*scale];
  };
  it('creates sparse interval points rather than exposing all render samples',()=>{
    const {doc,id}=created(),line=doc.lines[id];
    const points=automaticEdgeDetails(line,project(10));
    expect(points.length).toBeGreaterThan(0);
    expect(points.length).toBeLessThan(16);
    const anchors=localEdgeControls(line);
    for(const point of points) expect(anchors.every(a=>Math.abs(a.distance-point.distance)>0.1)).toBe(true);
    expect(automaticEdgeDetails(line,project(1))).toHaveLength(0);
    expect(automaticEdgeDetails(line,project(30)).length).toBeGreaterThan(points.length);
  });
  it('a between-square point reshapes a smooth interval and keeps its square anchors fixed',()=>{
    const {doc,id}=created(),line=doc.lines[id],anchors=localEdgeControls(line);
    const point=automaticEdgeDetails(line,project(10))[2],target=shift(point.point,0,0.3);
    const next=deformAutomaticDetail(doc,id,point.point,target);
    expect(next.lines[id].points).toContainEqual(target);
    expect(localEdgeControls(next.lines[id]).map(c=>c.point)).toEqual(anchors.map(c=>c.point));
    expect(next.lines[id].points[0]).toEqual(line.points[0]);
    expect(next.lines[id].points.at(-1)).toEqual(line.points.at(-1));
  });
  it('automatic points edit a picked approach before a bulb exists',()=>{
    const a=addLine(emptyDocument(),{layer:'road_left_edges',points:[xy(0,0),xy(20,0)],properties:{},manual:false});
    const point=automaticEdgeDetails(a.doc.lines[a.id],project(20))[0];
    const state={...initialEditorState,doc:a.doc,tool:'cul-de-sac' as const,culEditApproaches:true,
      culPicks:[{lineId:a.id,segment:0,point:xy(18,0)}]};
    const next=editorReducer(state,{type:'auto-edge-detail-drag',id:a.id,from:point.point,point:shift(point.point,0,0.5)});
    expect(next.doc).not.toBe(a.doc);
    expect(next.past).toHaveLength(1);
    expect(next.culPicks[0].segment).toBeLessThan(next.doc.lines[a.id].points.length-1);
    expect(drawing(editorReducer(next,{type:'undo'}).doc)).toEqual(drawing(a.doc));
  });
});
