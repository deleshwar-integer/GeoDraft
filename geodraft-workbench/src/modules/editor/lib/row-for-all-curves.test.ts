import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { editorReducer, initialEditorState } from '../state/editor-reducer';
import { fitCorner } from './corner-fit';
import { addLine, emptyDocument } from './document-ops';
import { rowForAllCurves } from './row-for-all-curves';
import { changeSavedCurve } from './saved-curves';
import type { EditorDocument } from './types';

const at = localFrame([-87, 42]).toLngLat;
function draw(doc: EditorDocument, layer: 'plat_boc_edges' | 'plat_row_edges', points: LngLat[]) {
  return addLine(doc, { layer, points, properties: {}, manual: false });
}

/** Both corners where a side road meets a main road. The main road's BOC is one line on each side. */
function twoCorners(withRow = true) {
  let doc = emptyDocument();
  const curves: string[] = [];
  for (const s of [-1, 1]) {
    const main = draw(doc, 'plat_boc_edges', [at(s * 100, 0), at(s * 4, 0)]), side = draw(main.doc, 'plat_boc_edges', [at(s * 4, 0), at(s * 4, 100)]);
    doc = side.doc;
    if (withRow || s < 0) {
      doc = draw(doc, 'plat_row_edges', [at(s * 100, 5), at(s * 8.5, 5)]).doc;
      doc = draw(doc, 'plat_row_edges', [at(s * 8.5, 5), at(s * 8.5, 100)]).doc;
    }
    const fit = fitCorner(doc, [{ lineId: main.id, segment: 0, point: at(s * 14, 0) }, { lineId: side.id, segment: 0, point: at(s * 4, 10) }], '35')!.apply!();
    doc = fit.doc;
    curves.push(fit.selected[0]);
  }
  return { doc, curves };
}

describe('ROW for all BOC curves', () => {
  it('does every curve in one step that undo takes back whole', () => {
    const { doc, curves } = twoCorners(), next = editorReducer({ ...initialEditorState, doc }, { type: 'apply-row-all' });
    expect(next.past).toHaveLength(1);
    expect(next.selection.lineIds).toHaveLength(2);
    expect(next.selection.lineIds.map(id => next.doc.lines[id].properties.boc_source_id)).toEqual(curves);
    const undone = editorReducer(next, { type: 'undo' }).doc;
    expect(undone.order).toEqual(doc.order);
    for (const id of doc.order) expect(undone.lines[id].points).toEqual(doc.lines[id].points);
  });

  it('afterwards changes only the curves that were edited again', () => {
    const { doc, curves } = twoCorners(), once = rowForAllCurves(doc).doc, again = rowForAllCurves(once);
    expect(again.doc).toBe(once);
    expect(again.current).toEqual(curves);
    const edited = changeSavedCurve(once, curves[1], 0, { radiusFt: 50 }), after = rowForAllCurves(edited);
    expect(after.changed).toEqual([curves[1]]);
    expect(after.current).toEqual([curves[0]]);
    expect(after.doc.order).toHaveLength(once.order.length);
  });

  it('finds nothing left to do where the BOC curve has a corner at its end', () => {
    const { doc, curves } = twoCorners(), bent = curves.reduce((d, id) => {
      const arc = d.lines[id].points, middle = localFrame(arc[arc.length >> 1]);
      return changeSavedCurve(d, id, 0, { via: middle.toLngLat(id === curves[0] ? -0.9 : 0.9, 0.9) });
    }, doc);
    const once = rowForAllCurves(bent);
    expect(once.changed).toEqual(curves);
    expect(rowForAllCurves(once.doc).current).toEqual(curves);
  });

  it('applies only the curves that were asked for, with the gap of each road', () => {
    const { doc, curves } = twoCorners(), next = editorReducer({ ...initialEditorState, doc }, { type: 'apply-row-all', ids: [curves[1]] });
    expect(rowForAllCurves(next.doc).current).toEqual([curves[1]]);
    const { gaps, changed } = rowForAllCurves(doc, id => id === curves[0]);
    expect(changed).toEqual([curves[0]]);
    expect(gaps[curves[0]][0]).toBeCloseTo(5 / 0.3048, 2);
    expect(gaps[curves[0]][1]).toBeCloseTo(4.5 / 0.3048, 2);
  });

  it('does the others when one curve has no ROW beside it, and says which', () => {
    const { doc, curves } = twoCorners(false), result = rowForAllCurves(doc);
    expect(result.changed).toEqual([curves[0]]);
    expect(result.skipped.map(item => item.id)).toEqual([curves[1]]);
  });
});
