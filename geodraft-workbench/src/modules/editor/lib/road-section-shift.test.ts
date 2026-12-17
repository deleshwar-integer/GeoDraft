import { editorReducer, initialEditorState } from '../state/editor-reducer';
import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { addLine, emptyDocument } from './document-ops';
import { prepareRoadShift, shiftRoadSection } from './road-section-shift';
import type { EditableLayerId } from './types';

const frame = localFrame([-88, 42]);
const xy = (x: number, y: number) => frame.toLngLat(x, y);
const approx = (points: LngLat[]) => points.map(point => frame.toLocal(point).map(value => Number(value.toFixed(4))));

describe('shift road section', () => {
  it('shifts only the highlighted block and preserves both edge widths', () => {
    let doc = emptyDocument();
    function add(layer: EditableLayerId, points: LngLat[], road: string) {
      const result = addLine(doc, { layer, points, properties: { road }, manual: false });
      doc = result.doc;
      return result.id;
    }

    const center = add('plat_boc_centerlines', [xy(0, 0), xy(120, 0)], 'Main Rd');
    const bocA = add('plat_boc_edges', [xy(0, -4), xy(120, -4)], 'Main Rd');
    add('plat_boc_edges', [xy(120, 4), xy(0, 4)], 'Main Rd');
    add('plat_row_edges', [xy(0, -10), xy(120, -10)], 'Main Rd');
    add('plat_row_edges', [xy(0, 10), xy(120, 10)], 'Main Rd');
    const firstCrossing = add('road_centerlines', [xy(30, -30), xy(30, 30)], 'First Ave');
    const secondCrossing = add('road_centerlines', [xy(90, -30), xy(90, 30)], 'Second Ave');
    add('road_centerlines', [xy(55, 0), xy(55, 20)], 'Driveway');
    add('plat_boc_edges', [xy(30, 4), xy(30, 22)], 'First Ave');
    add('plat_boc_edges', [xy(90, 4), xy(90, 22)], 'Second Ave');

    const section = prepareRoadShift(doc, bocA, xy(50, -4))!;
    expect(section.junctions).toBe(2);
    expect(approx(section.bounds)).toEqual([[30, 0], [90, 0]]);
    const shifted = shiftRoadSection(doc, section, xy(60, 3))!;
    expect(shifted.selected).toHaveLength(5);
    expect(approx(shifted.doc.lines[center].points)).toEqual([[0, 0], [30, 0]]);
    expect(shifted.doc.lines[firstCrossing]).toBe(doc.lines[firstCrossing]);
    expect(shifted.doc.lines[secondCrossing]).toBe(doc.lines[secondCrossing]);
    const y = shifted.selected.map(id => approx(shifted.doc.lines[id].points)[0][1]);
    expect(y).toEqual([3, -1, 7, -7, 13]);
  });

  it('continues across a centerline split and stops at a BOC bend', () => {
    let doc = emptyDocument();
    function add(layer: EditableLayerId, points: LngLat[], road: string) {
      const result = addLine(doc, { layer, points, properties: { road }, manual: false });
      doc = result.doc;
      return result.id;
    }
    add('plat_boc_centerlines', [xy(0, 0), xy(55, 0)], 'Main Rd');
    add('plat_boc_centerlines', [xy(55, 0), xy(120, 0)], 'Main Rd');
    const edge = add('plat_boc_edges', [xy(0, 4), xy(90, 4), xy(90, 22)], 'Main Rd');
    add('plat_boc_edges', [xy(30, 4), xy(30, 24)], 'First Ave');
    add('road_centerlines', [xy(55, 0), xy(55, 20)], 'Driveway');

    const section = prepareRoadShift(doc, edge, xy(48, 4))!;
    expect(approx(section.bounds)).toEqual([[30, 0], [90, 0]]);
    expect(section.pieces.filter(({ line }) => line.layer === 'plat_boc_centerlines')).toHaveLength(2);
    const edgeParts = section.pieces.find(({ line }) => line.id === edge)!.parts;
    expect(approx(edgeParts.find(part => part.moving)!.points)).toEqual([[30, 4], [90, 4]]);
    expect(approx(edgeParts.at(-1)!.points)).toEqual([[90, 4], [90, 22]]);
  });
});

describe('centerline displacement rule',()=>{
  it('rejects an isolated centerline translation in both point modes',()=>{
    const center=addLine(emptyDocument(),{layer:'plat_boc_centerlines',points:[xy(0,0),xy(100,0)],properties:{road:'Main Rd'},manual:false});
    for(const showVertexPoints of [false,true]){
      const state={...initialEditorState,doc:center.doc,showVertexPoints};
      expect(editorReducer(state,{type:'translate',vertices:{[center.id]:[0,1]},dLng:0,dLat:0.0001})).toBe(state);
    }
  });
  it('moves midpoint, BOC, ROW and structurally linked curves by the same displacement',()=>{
    let doc=emptyDocument();
    const add=(layer:EditableLayerId,points:LngLat[],properties:Record<string,unknown>)=>{
      const result=addLine(doc,{layer,points,properties,manual:false});doc=result.doc;return result.id;
    };
    const center=add('plat_boc_centerlines',[xy(0,0),xy(100,0)],{road:'Main Rd'});
    const boc=add('plat_boc_edges',[xy(0,12),xy(90,12)],{road:'Main Rd'});
    add('plat_boc_edges',[xy(0,-12),xy(100,-12)],{road:'Main Rd'});
    const row=add('plat_row_edges',[xy(0,30),xy(90,30)],{road:'Main Rd'});
    add('plat_row_edges',[xy(0,-30),xy(100,-30)],{road:'Main Rd'});
    const curve=add('plat_boc_edges',[xy(90,12),xy(95,15),xy(100,12)],{source_line_ids:[boc,boc]});
    const derived=add('plat_row_edges',[xy(90,30),xy(95,33),xy(100,30)],{boc_source_id:curve});
    const section=prepareRoadShift(doc,center,xy(50,0))!;
    const target=section.frame.toLngLat(0,2);
    const moved=shiftRoadSection(doc,section,target)!;
    const origin=section.frame.toLocal(section.midpoint),end=section.frame.toLocal(target);
    for(const id of [center,boc,row,curve,derived]){
      expect(moved.selected).toContain(id);
      const old=section.frame.toLocal(doc.lines[id].points[0]),next=section.frame.toLocal(moved.doc.lines[id].points[0]);
      expect(next[0]-old[0]).toBeCloseTo(end[0]-origin[0],5);
      expect(next[1]-old[1]).toBeCloseTo(end[1]-origin[1],5);
    }
    const y=(id:string)=>section.frame.toLocal(moved.doc.lines[id].points[0])[1];
    expect(y(boc)-y(center)).toBeCloseTo(12,4);
    expect(y(row)-y(center)).toBeCloseTo(30,4);
    expect(y(row)-y(boc)).toBeCloseTo(18,4);
  });
});
