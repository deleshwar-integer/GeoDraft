import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { radiusCurve, minimumCurveRadius } from './curves';
import { addLine, emptyDocument, translateVertices } from './document-ops';
import { changeSavedCurve, curveControls, curveRadiusFt, savedCurves } from './saved-curves';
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

describe('side handles of a curve', () => {
  const nudge = (p: [number, number], x: number, y: number) => { const f = localFrame(p); return f.toLngLat(x, y); };
  const heading = (a: [number, number], b: [number, number]) => { const [x, y] = localFrame(a).toLocal(b); return Math.atan2(y, x); };

  it('moves one side through the handle and leaves the ends and other handles in place', () => {
    const { doc, id, leg } = fixture(), before = curveControls(savedCurves(doc.lines[id])[0]);
    for (const control of [1, 3] as const) {
      const point = nudge(before[control], 0.3, -0.3), next = changeSavedCurve(doc, id, 0, { control, point });
      const curves = savedCurves(JSON.parse(JSON.stringify(next)).lines[id]);
      expect(curves).toHaveLength(1);
      expect(curves[0].controls).toEqual(before.map((p, i) => i === control ? point : p));
      for (const p of curves[0].controls!) expect(next.lines[id].points).toContainEqual(p);
      expect(next.lines[leg]).toBe(doc.lines[leg]);
    }
  });
  it('is made of true arcs that meet without a kink', () => {
    const { doc, id } = fixture(), at1 = curveControls(savedCurves(doc.lines[id])[0])[1];
    const line = changeSavedCurve(doc, id, 0, { control: 1, point: nudge(at1, 0.4, -0.4) }).lines[id];
    for (const arc of line.properties.corner_fit_arcs as [number, number][][]) {
      const radius = curveRadiusFt(arc)!, quarter = curveRadiusFt([arc[0], arc[Math.floor(arc.length / 4)], arc.at(-1)!])!;
      expect(quarter / radius).toBeCloseTo(1, 3);
    }
    for (let i = 2; i < line.points.length; i++) {
      const turn = heading(line.points[i - 1], line.points[i]) - heading(line.points[i - 2], line.points[i - 1]);
      expect(Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)))).toBeLessThan(0.07);
    }
  });
  it('stays one editable curve through further drags, a moved end, and becomes one arc again with a radius', () => {
    const { doc, id, leg } = fixture(), at1 = curveControls(savedCurves(doc.lines[id])[0])[1];
    let next = changeSavedCurve(doc, id, 0, { control: 1, point: nudge(at1, 0.2, -0.2) });
    next = changeSavedCurve(next, id, 0, { via: nudge(curveControls(savedCurves(next.lines[id])[0])[2], 0.1, -0.1) });
    next = changeSavedCurve(next, id, 0, { endpoint: 'start', point: at(-1, 0) });
    expect(savedCurves(next.lines[id])).toHaveLength(1);
    expect(next.lines[leg].points.at(-1)).toEqual(at(-1, 0));
    expect(next.lines[id].properties.shaped_curves).toHaveLength(1);
    const round = changeSavedCurve(next, id, 0, { radiusFt: 60 });
    expect(round.lines[id].properties.corner_fit_arcs).toHaveLength(1);
    expect(round.lines[id].properties.shaped_curves).toBeUndefined();
  });
  it('ignores a drag that would fold the curve', () => {
    const { doc, id, arc } = fixture();
    expect(changeSavedCurve(doc, id, 0, { control: 1, point: arc[0] })).toBe(doc);
    expect(changeSavedCurve(doc, id, 0, { control: 1, point: at(30, 30) })).toBe(doc);
  });
});
