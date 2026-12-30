import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { editorReducer, initialEditorState } from '../state/editor-reducer';
import { fitCorner } from './corner-fit';
import { fitCulDeSac } from './cul-de-sac';
import { addLine, emptyDocument } from './document-ops';
import { prepareRowOffset } from './row-offset';
import { changeSavedCurve, curveControls, savedCurves } from './saved-curves';
import type { EditorDocument } from './types';

const FT = 0.3048;
const frame = localFrame([-87, 42]), at = frame.toLngLat;

function draw(doc: EditorDocument, layer: 'plat_boc_edges' | 'plat_row_edges', points: LngLat[]) {
  return addLine(doc, { layer, points, properties: {}, manual: false });
}

/** A BOC corner at the origin between a road going west and one going north, with ROW `west` and `north` metres behind it. */
function corner({ west = 5.8, north = 4.6, radiusFt = '40', flip = false } = {}) {
  const turn = (points: LngLat[]) => flip ? [...points].reverse() : points;
  const a = draw(emptyDocument(), 'plat_boc_edges', [at(-100, 0), at(0, 0)]);
  const b = draw(a.doc, 'plat_boc_edges', [at(0, 0), at(0, 100)]);
  const rowWest = draw(b.doc, 'plat_row_edges', turn([at(-100, west), at(-north, west)]));
  const rowNorth = draw(rowWest.doc, 'plat_row_edges', turn([at(-north, west), at(-north, 100)]));
  // The far side of the west road, whose ROW used to be taken for this corner's.
  const far = draw(rowNorth.doc, 'plat_boc_edges', [at(-100, -6.7), at(100, -6.7)]);
  const rowFar = draw(far.doc, 'plat_row_edges', [at(-100, -12.5), at(100, -12.5)]);
  const built = fitCorner(rowFar.doc, [{ lineId: a.id, segment: 0, point: at(-10, 0) }, { lineId: b.id, segment: 0, point: at(0, 10) }], radiusFt)!.apply!();
  return { doc: built.doc, curve: built.selected[0], west: rowWest.id, north: rowNorth.id, far: rowFar.id };
}
const open = (doc: EditorDocument, id: string) => editorReducer({ ...initialEditorState, doc }, { type: 'begin-row-offset', id });
const apply = (doc: EditorDocument, id: string) => editorReducer(open(doc, id), { type: 'apply-row-offset' });
const tips = (doc: EditorDocument, id: string) => [doc.lines[id].points[0], doc.lines[id].points.at(-1)!];
/** The sharpest turn of a path between its approaches, in degrees. */
function largestTurn(points: LngLat[]) {
  const xy = points.map(frame.toLocal), headings = xy.slice(1).map((p, i) => Math.atan2(p[1] - xy[i][1], p[0] - xy[i][0]));
  return Math.max(...headings.slice(1).map((h, i) => Math.abs(Math.atan2(Math.sin(h - headings[i]), Math.cos(h - headings[i]))))) * 180 / Math.PI;
}

describe('ROW around a corner', () => {
  it('uses the ROW behind the corner when its two roads have different gaps', () => {
    const { doc, curve, west, north, far } = corner(), begun = open(doc, curve);
    expect([...begun.rowOffset!.replaceIds].sort()).toEqual([west, north].sort());
    const fit = prepareRowOffset(doc, begun.rowOffset!);
    expect(fit.error).toBe('');
    expect('warning' in fit).toBe(false);
    for (const { gapFt } of fit.checks) {
      expect(gapFt).toBeGreaterThan(4.6 / FT - 0.1);
      expect(gapFt).toBeLessThan(5.8 / FT + 0.1);
    }
    expect(apply(doc, curve).doc.lines[far]).toBe(doc.lines[far]);
  });

  it('keeps one gap all along the curve, whatever way the ROW lines were drawn', () => {
    for (const flip of [false, true]) {
      const { doc, curve } = corner({ west: 5, north: 5, flip }), fit = prepareRowOffset(doc, open(doc, curve).rowOffset!);
      expect(fit.error).toBe('');
      expect(fit.checks.length).toBeGreaterThan(50);
      for (const { gapFt } of fit.checks) expect(Math.abs(gapFt - 5 / FT)).toBeLessThan(0.01);
    }
  });

  it('trims the two ROW lines to the curve and keeps their outer points exactly', () => {
    const { doc, curve, west, north } = corner(), next = apply(doc, curve), [added] = next.selection.lineIds;
    expect(next.past).toHaveLength(1);
    expect(next.doc.lines[west].points[0]).toEqual(doc.lines[west].points[0]);
    expect(next.doc.lines[north].points.at(-1)).toEqual(doc.lines[north].points.at(-1));
    const ends = tips(next.doc, added);
    expect(tips(next.doc, west)).toContainEqual(ends.find(p => tips(next.doc, west).some(q => q.join() === p.join())));
    expect(tips(next.doc, north)).toContainEqual(ends.find(p => tips(next.doc, north).some(q => q.join() === p.join())));
    const undone = editorReducer(next, { type: 'undo' }).doc;
    expect(undone.lines[west].points).toEqual(doc.lines[west].points);
    expect(undone.lines[added]).toBeUndefined();
  });

  it('replaces its own curve when the BOC is reshaped, both larger and smaller', () => {
    const { doc, curve } = corner({ west: 5, north: 5 }), first = apply(doc, curve).doc;
    for (const radiusFt of [45, 60]) {
      const changed = changeSavedCurve(first, curve, 0, { radiusFt }), fit = prepareRowOffset(changed, open(changed, curve).rowOffset!);
      expect(fit.error).toBe('');
      expect(apply(changed, curve).doc.order).toHaveLength(first.order.length);
    }
  });

  it('keeps the exact gap with a sharp ROW corner when the BOC radius is below the gap', () => {
    for (const radiusFt of ['10', '14', '17']) {
      const { doc, curve } = corner({ west: 5, north: 5, radiusFt }), fit = prepareRowOffset(doc, open(doc, curve).rowOffset!);
      expect(fit.error).toBe('');
      for (const { gapFt } of fit.checks) expect(Math.abs(gapFt - 5 / FT)).toBeLessThan(0.01);
      const next = apply(doc, curve).doc;
      expect(apply(next, curve).doc.order).toHaveLength(next.order.length);
    }
  });

  it('keeps a corner that the BOC has itself, at the same gap', () => {
    const { doc, curve } = corner({ west: 5, north: 5 });
    // A deeper bend no longer runs on straight into the two edges.
    const middle = curveControls(savedCurves(doc.lines[curve])[0])[2], bent = changeSavedCurve(doc, curve, 0, { via: localFrame(middle).toLngLat(-0.9, 0.9) });
    const fit = prepareRowOffset(bent, open(bent, curve).rowOffset!);
    expect(fit.error).toBe('');
    for (const { gapFt } of fit.checks) expect(Math.abs(gapFt - 5 / FT)).toBeLessThan(0.01);
    expect(largestTurn(fit.points)).toBeGreaterThan(10);
  });

  it('keeps the part of a ROW line that goes on past the corner, also when applied again', () => {
    for (const reversed of [false, true]) {
      const { doc, curve, west } = corner(), points = [at(-100, 5.8), at(50, 5.8), at(90, 5.8)];
      const long = { ...doc, lines: { ...doc.lines, [west]: { ...doc.lines[west], points: reversed ? points.reverse() : points } } };
      const next = apply(long, curve).doc, rests = next.order.filter(id => next.lines[id].properties.row_beyond_curve);
      expect(rests).toHaveLength(1);
      const rest = next.lines[rests[0]].points;
      expect(rest.slice(1)).toEqual([at(50, 5.8), at(90, 5.8)]);
      expect(tips(next, west)).toContainEqual(rest[0]);
      for (const radiusFt of [45, 60]) {
        const again = apply(changeSavedCurve(next, curve, 0, { radiusFt }), curve).doc, kept = again.order.filter(id => again.lines[id].properties.row_beyond_curve);
        expect(again.order).toHaveLength(next.order.length);
        expect(kept).toHaveLength(1);
        expect(again.lines[kept[0]].points.at(-1)).toEqual(at(90, 5.8));
        expect(tips(again, west)).toContainEqual(again.lines[kept[0]].points[0]);
      }
    }
  });

  it('joins a third ROW line to the new curve along its own direction', () => {
    const { doc, curve } = corner(), third = draw(doc, 'plat_row_edges', [at(-4.6, 5.8), at(-30, 30)]);
    const next = editorReducer(open(third.doc, curve), { type: 'apply-row-offset' }), [tip, far] = next.doc.lines[third.id].points;
    expect(next.doc.lines[next.selection.lineIds[0]].points).toContainEqual(tip);
    expect(far).toEqual(at(-30, 30));
    const [x, y] = frame.toLocal(tip);
    expect((y - 5.8) / (x + 4.6)).toBeCloseTo((30 - 5.8) / (-30 + 4.6), 4);
    expect(editorReducer(next, { type: 'undo' }).doc.lines[third.id].points).toEqual(third.doc.lines[third.id].points);
  });

  it('stops when a third line cannot reach the new curve', () => {
    // It comes from the road side and points away from the curve.
    const { doc, curve } = corner(), away = draw(doc, 'plat_row_edges', [at(-4.6, 5.8), at(0, 14)]).doc;
    expect(prepareRowOffset(away, open(away, curve).rowOffset!).error).toContain('does not reach');
    expect(apply(away, curve).doc).toBe(away);
  });

  it('follows a curve shaped with the side handles', () => {
    const { doc, curve } = corner({ west: 5, north: 5 }), point = curveControls(savedCurves(doc.lines[curve])[0])[1];
    const shaped = changeSavedCurve(doc, curve, 0, { control: 1, point: localFrame(point).toLngLat(-0.4, 0.4) });
    expect(shaped).not.toBe(doc);
    const fit = prepareRowOffset(shaped, open(shaped, curve).rowOffset!);
    expect(fit.error).toBe('');
    for (const { gapFt } of fit.checks) expect(Math.abs(gapFt - 5 / FT)).toBeLessThan(0.01);
  });
});

describe('ROW around a cul-de-sac', () => {
  it('keeps the exact gap round a slanted cul-de-sac whose entry radii are far below it', () => {
    const slant = Math.tan(9 * Math.PI / 180), road = (y: number) => [at(-60, y), at(-8, y), at(0, y - 8 * slant)];
    const ids: string[] = [];
    let doc = emptyDocument();
    for (const [layer, y] of [['plat_boc_edges', 3.4], ['plat_boc_edges', -3.4], ['plat_row_edges', 9.2], ['plat_row_edges', -9.2]] as const) {
      const added = draw(doc, layer, road(y));
      doc = added.doc;
      ids.push(added.id);
    }
    const center = [9, -4.5], on = (angle: number) => at(center[0] + 7.9 * Math.cos(angle), center[1] + 7.9 * Math.sin(angle));
    const built = fitCulDeSac(doc, [{ lineId: ids[0], segment: 1, point: at(-4, 2.7) }, { lineId: ids[1], segment: 1, point: at(-4, -4) }], [on(1.5), on(0), on(-1.5)], { bulbFt: '', entryFt: '' });
    expect(built.error).toBe('');
    const applied = built.apply!(), fit = prepareRowOffset(applied.doc, open(applied.doc, applied.selected[1]).rowOffset!);
    expect(fit.error).toBe('');
    const [from, to] = fit.around!.gapsFt;
    expect(Math.abs(from - to)).toBeLessThan(0.01);
    for (const { gapFt } of fit.checks) expect(Math.abs(gapFt - from)).toBeLessThan(0.02);
  });

  function bulb(gaps: [number, number]) {
    const a = draw(emptyDocument(), 'plat_boc_edges', [at(-60, 5), at(0, 5)]), b = draw(a.doc, 'plat_boc_edges', [at(-60, -5), at(0, -5)]);
    const top = draw(b.doc, 'plat_row_edges', [at(-60, 5 + gaps[0]), at(0, 5 + gaps[0])]), bottom = draw(top.doc, 'plat_row_edges', [at(-60, -5 - gaps[1]), at(0, -5 - gaps[1])]);
    const built = fitCulDeSac(bottom.doc, [{ lineId: a.id, segment: 0, point: at(-5, 5) }, { lineId: b.id, segment: 0, point: at(-5, -5) }],
      [at(0, 15), at(15, 0), at(0, -15)], { bulbFt: '', entryFt: '10' }).apply!();
    return { doc: built.doc, curve: built.selected[1], top: top.id, bottom: bottom.id };
  }

  it('keeps the measured gap round the bulb and also where the entry curves are tighter than the gap', () => {
    // Drawn lines are rarely exactly the same distance away on both sides.
    for (const gaps of [[5.5, 5.5], [5.49, 5.53]] as [number, number][]) {
      const { doc, curve, top, bottom } = bulb(gaps), begun = open(doc, curve), fit = prepareRowOffset(doc, begun.rowOffset!);
      expect(begun.rowOffset!.replaceIds).toEqual([top, bottom]);
      expect(fit.error).toBe('');
      expect('warning' in fit).toBe(false);
      for (const { gapFt } of fit.checks) {
        expect(gapFt).toBeGreaterThan(gaps[0] / FT - 0.01);
        expect(gapFt).toBeLessThan(gaps[1] / FT + 0.01);
      }
      const next = editorReducer(begun, { type: 'apply-row-offset' });
      expect(next.doc.order).toHaveLength(doc.order.length + 1);
      expect(Math.max(...next.doc.lines[next.selection.lineIds[0]].points.map(p => frame.toLocal(p)[0]))).toBeCloseTo(15 + gaps[0], 1);
    }
  });
});
