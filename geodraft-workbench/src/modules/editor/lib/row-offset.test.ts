import type { RowFieldReference } from './row-field-reference';
import {describe,it,expect} from 'vitest';
import {localFrame} from '../../../shared/lib/geo-math';
import {addLine,emptyDocument} from './document-ops';
import {fitCulDeSac} from './cul-de-sac';
import {parallelRow,detectRowGap,bocOffsetSource,applyRowOffset,prepareRowOffset,rowOffsetBendLimit} from './row-offset';
import {editorReducer,initialEditorState} from '../state/editor-reducer';
const frame=localFrame([-87,42]),at=frame.toLngLat;
function fieldRef(sourceId:string,gapFt=10):RowFieldReference {
  return {sourceId,artifact:'/runs/test/plat_field_points.geojson',road:'test road',unit:'ft',stations:[{fid:8,rowWidth:20+gapFt*2,bocWidth:20}]};
}
function straight(){
  const boc=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[at(0,0),at(100,0)],properties:{},manual:false});
  const row=addLine(boc.doc,{layer:'plat_row_edges',points:[at(0,3.048),at(100,3.048)],properties:{label:'ROW'},manual:false});
  return {doc:row.doc,boc:boc.id,row:row.id};
}
describe('BOC to ROW perpendicular offset',()=>{
  it('detects the existing straight gap and side without confusing total road width',()=>{
    const {doc,boc,row}=straight();const detected=detectRowGap(doc,doc.lines[boc].points)!;
    expect(detected.gapFt).toBeCloseTo(10,5);expect(detected.side).toBe(1);expect(detected.ids).toEqual([row]);
  });
  it('preserves perpendicular distance on both sides of a diagonal line',()=>{
    for(const gap of [3.048,-3.048]){
      const result=parallelRow([at(0,0),at(50,50)],gap);
      expect(result.error).toBe('');expect(result.maxErrorFt).toBeLessThan(0.001);
      for(const check of result.checks)expect(Math.hypot(...localFrame(check.from).toLocal(check.to))).toBeCloseTo(Math.abs(gap),4);
    }
  });
  it('offsets an entire rounded bulb and its joined approaches with the measured gap',()=>{
    const a=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[at(-60,5),at(-40,5),at(0,5)],properties:{},manual:false});
    const b=addLine(a.doc,{layer:'plat_boc_edges',points:[at(-60,-5),at(-40,-5),at(0,-5)],properties:{},manual:false});
    const fit=fitCulDeSac(b.doc,[{lineId:a.id,segment:1,point:at(-5,5)},{lineId:b.id,segment:1,point:at(-5,-5)}],
      [at(0,15),at(15,0),at(0,-15)],{bulbFt:'',entryFt:'15'});
    const built=fit.apply!(),source=bocOffsetSource(built.doc,built.selected[1])!;
    expect(source.points[0]).toEqual(at(-60,5));expect(source.points.at(-1)).toEqual(at(-60,-5));
    const offset=parallelRow(source.points,2);
    expect(offset.error).toBe('');expect(offset.checks.length).toBeGreaterThan(100);
    expect(offset.maxErrorFt).toBeLessThan(0.01);
    expect(bocOffsetSource(built.doc,a.id)?.id).toBe(source.id);
  });
  it('rejects inconsistent existing spacing instead of averaging it away',()=>{
    const {doc,boc,row}=straight();
    const changed={...doc,lines:{...doc.lines,[row]:{...doc.lines[row],points:[at(0,3),at(100,5)]}}};
    expect(detectRowGap(changed,changed.lines[boc].points)).toBeNull();
  });
  it('blocks impossible inner radii, spikes, crossings and invalid values',()=>{
    const circle=Array.from({length:91},(_,i)=>at(5*Math.cos(i*Math.PI/90),5*Math.sin(i*Math.PI/90)));
    expect(parallelRow(circle,6).error).not.toBe('');
    expect(parallelRow([at(0,0),at(5,5),at(0,5),at(5,0)],1).error).not.toBe('');
    for(const gap of [0,NaN,Infinity])expect(parallelRow([at(0,0),at(10,0)],gap).error).not.toBe('');
  });
  it('updates only selected ROW and retains the exact BOC document geometry',()=>{
    const {doc,boc,row}=straight();
    const result=applyRowOffset(doc,{reference:fieldRef(boc),sourceId:boc,gapFt:'10',side:1,replaceIds:[row]})!;
    expect(result.id).toBe(row);expect(result.doc.lines[boc]).toBe(doc.lines[boc]);
    expect(result.doc.lines[row].properties.offset_ft).toBe(10);
    expect(prepareRowOffset(doc,{reference:fieldRef(boc),sourceId:boc,gapFt:'',side:1,replaceIds:[]}).error).not.toBe('');
  });
  it('creates a new ROW without removing existing lines when no replacement is selected',()=>{
    const {doc,boc,row}=straight();const result=applyRowOffset(doc,{reference:fieldRef(boc),sourceId:boc,gapFt:'10',side:-1,replaceIds:[]})!;
    expect(result.doc.lines[row]).toBe(doc.lines[row]);expect(result.doc.order.length).toBe(doc.order.length+1);
    expect(result.doc.lines[result.id].layer).toBe('plat_row_edges');
  });
  it('commits replacement as one undoable saved transaction',()=>{
    const {doc,boc,row}=straight();
    const begun=editorReducer({...initialEditorState,doc},{type:'begin-row-offset',id:boc});
    expect(begun.rowOffset?.replaceIds).toEqual([row]);
    const measured=editorReducer(begun,{type:'set-row-field-reference',sourceId:boc,reference:fieldRef(boc)});
    const applied=editorReducer(measured,{type:'apply-row-offset'});
    expect(applied.tool).toBe('select');expect(applied.past).toHaveLength(1);
    const undone=editorReducer(applied,{type:'undo'});
    expect(undone.doc.lines[row].points).toEqual(doc.lines[row].points);
    expect(undone.doc.lines[boc].points).toEqual(doc.lines[boc].points);
    const redone=editorReducer(undone,{type:'redo'});
    expect(redone.doc.lines[row].points).toEqual(applied.doc.lines[row].points);
  });
  it('preserves long ROW tails and their exact outside connections',()=>{
    const {doc,boc,row}=straight();
    const extended={...doc,lines:{...doc.lines,[row]:{...doc.lines[row],points:[at(-20,3.048),at(120,3.048)]}}};
    const joined=addLine(extended,{layer:'plat_row_edges',points:[at(120,3.048),at(150,3.048)],properties:{},manual:false});
    const result=applyRowOffset(joined.doc,{reference:fieldRef(boc),sourceId:boc,gapFt:'10',side:1,replaceIds:[row]})!;
    expect(result).not.toBeNull();
    expect(result.doc.lines[row].points[0]).toEqual(at(-20,3.048));
    expect(result.doc.lines[row].points.at(-1)).toEqual(at(120,3.048));
    expect(result.doc.lines[joined.id]).toBe(joined.doc.lines[joined.id]);
  });
  it('handles a reversed ROW and refuses to erase an unrelated ROW',()=>{
    const {doc,boc,row}=straight();
    const reversed={...doc,lines:{...doc.lines,[row]:{...doc.lines[row],points:[...doc.lines[row].points].reverse()}}};
    expect(applyRowOffset(reversed,{reference:fieldRef(boc),sourceId:boc,gapFt:'10',side:1,replaceIds:[row]})).not.toBeNull();
    const unrelated=addLine(doc,{layer:'plat_row_edges',points:[at(0,50),at(100,50)],properties:{},manual:false});
    const fit=prepareRowOffset(unrelated.doc,{reference:fieldRef(boc),sourceId:boc,gapFt:'10',side:1,replaceIds:[row,unrelated.id]});
    expect(fit.error).not.toBe('');
    expect(applyRowOffset(unrelated.doc,{reference:fieldRef(boc),sourceId:boc,gapFt:'10',side:1,replaceIds:[row,unrelated.id]})).toBeNull();
  });
  it('does not silently move an external ROW junction outside the edited section',()=>{
    const {doc,boc,row}=straight();
    const branch=addLine(doc,{layer:'plat_row_edges',points:[at(0,3.048),at(-10,10)],properties:{},manual:false});
    const fit=prepareRowOffset(branch.doc,{reference:fieldRef(boc),sourceId:boc,gapFt:'12',side:1,replaceIds:[row]});
    expect(fit.error).not.toBe('');
  });

  it('detects both ROW approaches and replaces their missing bulb with one connected offset path',()=>{
    const a=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[at(-60,5),at(-40,5),at(0,5)],properties:{},manual:false});
    const b=addLine(a.doc,{layer:'plat_boc_edges',points:[at(-60,-5),at(-40,-5),at(0,-5)],properties:{},manual:false});
    const fit=fitCulDeSac(b.doc,[{lineId:a.id,segment:1,point:at(-5,5)},{lineId:b.id,segment:1,point:at(-5,-5)}],
      [at(0,15),at(15,0),at(0,-15)],{bulbFt:'',entryFt:'15'});
    const built=fit.apply!();
    const top=addLine(built.doc,{layer:'plat_row_edges',points:[at(-70,7),at(0,7)],properties:{},manual:false});
    const bottom=addLine(top.doc,{layer:'plat_row_edges',points:[at(-70,-7),at(0,-7)],properties:{},manual:false});
    const source=bocOffsetSource(bottom.doc,built.selected[1])!,detected=detectRowGap(bottom.doc,source.points)!;
    expect(detected.ids.sort()).toEqual([top.id,bottom.id].sort());
    const result=applyRowOffset(bottom.doc,{reference:fieldRef(source.id,detected.gapFt),sourceId:source.id,gapFt:String(detected.gapFt),side:detected.side,replaceIds:detected.ids})!;
    expect(result).not.toBeNull();
    expect(result.doc.lines[result.id].points[0]).toEqual(at(-70,7));
    expect(result.doc.lines[result.id].points.at(-1)).toEqual(at(-70,-7));
    expect(result.doc.lines[bottom.id]).toBeUndefined();
    expect(result.doc.lines[source.id]).toBe(bottom.doc.lines[source.id]);
  });

  it('explains a real inside-bend limit without suggesting a smaller measured gap',()=>{
    const radius=10.966986598640707*0.3048;
    const arc=Array.from({length:61},(_,i)=>at(radius*Math.cos(i*Math.PI/180),radius*Math.sin(i*Math.PI/180)));
    const gap=18.022685*0.3048;
    const limit=rowOffsetBendLimit(arc,gap)!;
    expect(limit.radiusFt).toBeCloseTo(10.9669866,3);
    const result=parallelRow(arc,gap);
    expect(result.error).toContain('10.967 ft');
    expect(result.error).toContain('18.023 ft');
    expect(result.error).toContain('Keep the measured gap');
    expect(result.blockedPoint).toBeDefined();
    // The same gap on the outer side increases the radius and remains valid.
    expect(parallelRow(arc,-gap).error).toBe('');
  });

  it('cannot apply drawn spacing without a GPKG reference or override its measured value',()=>{
    const {doc,boc}=straight();
    expect(applyRowOffset(doc,{sourceId:boc,gapFt:'10',side:1,replaceIds:[]})).toBeNull();
    expect(applyRowOffset(doc,{sourceId:boc,gapFt:'12',side:1,replaceIds:[],reference:fieldRef(boc)})).toBeNull();
    const begun=editorReducer({...initialEditorState,doc},{type:'begin-row-offset',id:boc});
    expect(begun.rowOffset?.measurementBasis).toBe('existing-row');
    expect(Number(begun.rowOffset?.gapFt)).toBeCloseTo(10,5);
    const applied=editorReducer(begun,{type:'apply-row-offset'});
    expect(applied).not.toBe(begun);
    expect(applied.doc.lines[boc]).toBe(doc.lines[boc]);
  });

});

describe('BOC approach offset diagnostics',()=>{
  it('marks a folded approach join even when the circular bend radius exceeds the measured gap',()=>{
    const arc=Array.from({length:101},(_,i)=>at(10*Math.cos(i*Math.PI/200),10*Math.sin(i*Math.PI/200)));
    const gap=5;
    const points=[...arc,at(-30,7)];
    expect(parallelRow(arc,gap).error).toBe('');
    const result=parallelRow(points,gap);
    expect(result.error).toContain('meet tangentially');
    expect(result.error).toContain('Keep the measured GPKG gap');
    expect(result.blockedPoint).toBeDefined();
  });
});

describe('existing drawing measurement offset',()=>{
  it('copies the edited BOC at the detected gap and rejects stale gap overrides',()=>{
    const {doc,boc}=straight();
    const source=bocOffsetSource(doc,boc)!;
    const detected=detectRowGap(doc,source.points)!;
    const options={sourceId:boc,gapFt:String(detected.gapFt),side:detected.side,replaceIds:[],measurementBasis:'existing-row' as const};
    const fit=prepareRowOffset(doc,options);
    expect(fit.error).toBe('');
    expect(fit.maxErrorFt).toBeLessThan(0.01);
    expect(applyRowOffset(doc,options)?.doc.lines[boc]).toBe(doc.lines[boc]);
    expect(prepareRowOffset(doc,{...options,gapFt:'12'}).error).not.toBe('');
    const missing={...doc,order:doc.order.filter(id=>doc.lines[id].layer!=='plat_row_edges')};
    expect(prepareRowOffset(missing,options).error).toContain('missing or varies');
  });
});

describe('trimmed shoulder preview',()=>{
 it('creates one continuous path for an oversized inside offset and discloses the lost exact gap',()=>{
  const a=addLine(emptyDocument(),{layer:'plat_boc_edges',points:[at(-60,5),at(-40,5),at(0,5)],properties:{},manual:false});
  const b=addLine(a.doc,{layer:'plat_boc_edges',points:[at(-60,-5),at(-40,-5),at(0,-5)],properties:{},manual:false});
  const fit=fitCulDeSac(b.doc,[{lineId:a.id,segment:1,point:at(-5,5)},{lineId:b.id,segment:1,point:at(-5,-5)}],[at(0,15),at(15,0),at(0,-15)],{bulbFt:'',entryFt:'10'});
  const built=fit.apply!(),source=bocOffsetSource(built.doc,built.selected[1])!;
  expect(parallelRow(source.points,5.5).error).not.toBe('');
  const result=parallelRow(source.points,5.5,true);
  expect(result.error).toBe('');
  expect(result.points.length).toBeGreaterThan(2);
  expect('warning' in result&&result.warning).toContain('cannot preserve');
 });
});
