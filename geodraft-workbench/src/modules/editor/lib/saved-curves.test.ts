import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { radiusCurve, minimumCurveRadius } from './curves';
import { addLine, emptyDocument, translateVertices } from './document-ops';
import { changeSavedCurve, curveRadiusFt, savedCurves } from './saved-curves';
const frame = localFrame([-87, 42]);
const at = (x: number, y: number) => frame.toLngLat(x, y);
function fixture() {
  const arc = radiusCurve(at(0, 0), at(10, 10), { radius:'10', side:1 });
  const added = addLine(emptyDocument(), { layer:'plat_boc_edges', points:arc,
    properties:{corner_fit_arcs:[arc]}, manual:false });
  const joined = addLine(added.doc, { layer:'plat_boc_edges', points:[at(-10, 0), arc[0]], properties:{}, manual:false });
  return { doc:joined.doc, id:added.id, leg:joined.id, arc };
}
describe('saved curve edits', () => {
  it('retains editable metadata after save and reload', () => {
    const { doc, id } = fixture();
    expect(savedCurves(JSON.parse(JSON.stringify(doc)).lines[id])).toHaveLength(1);
  });
  it('changes radius accurately while preserving exact endpoints and joins', () => {
    const { doc, id, leg, arc } = fixture();
    const next = changeSavedCurve(doc, id, 0, { radiusFt:40 });
    expect(curveRadiusFt(next.lines[id].points)).toBeCloseTo(40, 5);
    expect(next.lines[id].points[0]).toEqual(arc[0]);
    expect(next.lines[id].points.at(-1)).toEqual(arc.at(-1));
    expect(next.lines[leg]).toBe(doc.lines[leg]);
    expect(savedCurves(next.lines[id])).toHaveLength(1);
  });
  it('rejects impossible, nonfinite and empty radii without altering the document', () => {
    const { doc, id } = fixture();
    for (const radiusFt of [0, -1, 1, NaN, Infinity]) expect(changeSavedCurve(doc,id,0,{radiusFt})).toBe(doc);
  });
  it('accepts a semicircle at the minimum radius', () => {
    const { doc,id,arc } = fixture();
    const radiusFt = minimumCurveRadius([arc[0], arc.at(-1)!]) / 0.3048;
    expect(changeSavedCurve(doc,id,0,{radiusFt})).not.toBe(doc);
  });
  it('reshapes through the green control without moving either endpoint', () => {
    const { doc,id,arc } = fixture();
    const next = changeSavedCurve(doc,id,0,{via:at(0,8)});
    expect(next).not.toBe(doc);
    expect(next.lines[id].points[0]).toEqual(arc[0]);
    expect(next.lines[id].points.at(-1)).toEqual(arc.at(-1));
    expect(savedCurves(next.lines[id])).toHaveLength(1);
  });
  it('keeps the straight leg attached when the curve endpoint moves', () => {
    const { doc,id,leg } = fixture();
    const target = at(1,0);
    const next = changeSavedCurve(doc,id,0,{endpoint:'start',point:target});
    expect(next.lines[id].points[0]).toEqual(target);
    expect(next.lines[leg].points.at(-1)).toEqual(target);
  });
  it('keeps the curve attached when the adjoining straight endpoint moves', () => {
    const { doc,id,leg } = fixture();
    const next = translateVertices(doc,{[leg]:[1]},0.00001,0);
    expect(next.lines[id].points[0]).toEqual(next.lines[leg].points.at(-1));
    expect(savedCurves(next.lines[id])).toHaveLength(1);
  });
});
