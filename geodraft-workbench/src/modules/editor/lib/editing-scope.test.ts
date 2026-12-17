import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../shared/types/geo';
import { addLine, emptyDocument, translateVertices } from './document-ops';
import { editingScope } from './editing-scope';
import { deformAutomaticDetail, deformLocalEdge, localEdgeControls } from './local-edge-edit';
import { moveRawEdgeVertices } from './raw-edge-edit';
import type { EditorDocument } from './types';

/** Two road edges joined by a bulb, among lines that have nothing to do with them. */
function drawing() {
  let doc = emptyDocument();
  const add = (points: LngLat[], properties = {}) => {
    const added = addLine(doc, { layer: 'plat_boc_edges', points, properties, manual: false });
    doc = added.doc;
    return added.id;
  };
  for (let i = 0; i < 20; i++) add([[1 + i, 1], [1 + i, 2]]);
  const left = add([[0, 0], [0.0005, 0]]);
  const right = add([[0, 0.0001], [0.0005, 0.0001]]);
  const bulb = add([[0.0005, 0], [0.0006, -0.0001], [0.0008, 0.00005], [0.0006, 0.0002], [0.0005, 0.0001]],
    { source_line_ids: [left, right], corner_fit_arcs: [] });
  return { doc, left, right, bulb };
}

/** The lines an operation changed. */
const changes = (before: EditorDocument, after: EditorDocument) =>
  Object.fromEntries(after.order.filter(id => after.lines[id] !== before.lines[id]).map(id => [id, after.lines[id]]));

describe('editing scope', () => {
  it('holds the edited line and the lines a cul-de-sac joins to it, and nothing else', () => {
    const { doc, left, right, bulb } = drawing();
    expect(editingScope(doc, [left]).order.sort()).toEqual([left, right, bulb].sort());
    expect(editingScope(doc, [doc.order[3]]).order).toEqual([doc.order[3]]);
    expect(editingScope(doc, ['missing']).order).toEqual([]);
  });

  it('previews every kind of drag exactly as the whole drawing would', () => {
    const { doc, left, bulb } = drawing();
    const control = localEdgeControls(doc.lines[bulb])[3];
    const [first, second] = localEdgeControls(doc.lines[bulb]);
    const between: LngLat = [(first.point[0] + second.point[0]) / 2, (first.point[1] + second.point[1]) / 2];
    const drags: [string, (on: EditorDocument) => EditorDocument][] = [
      [left, on => translateVertices(on, { [left]: [1] }, 1e-5, 2e-5)],
      [left, on => moveRawEdgeVertices(on, { [left]: [1] }, 1e-5, 2e-5)],
      [bulb, on => deformLocalEdge(on, bulb, control.distance, [control.point[0] + 1e-5, control.point[1]])],
      [bulb, on => deformLocalEdge(on, bulb, 0, [0.00051, 0.00001])],
      [bulb, on => deformAutomaticDetail(on, bulb, between, [between[0] + 1e-5, between[1]])],
    ];
    for (const [id, drag] of drags) {
      const scope = editingScope(doc, [id]);
      const expected = changes(doc, drag(doc));
      expect(Object.keys(expected).length).toBeGreaterThan(0);
      expect(changes(scope, drag(scope))).toEqual(expected);
    }
  });
});
