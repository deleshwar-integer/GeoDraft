import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../src/shared/types/geo.ts';
import {
  addLine, cutBetweenPoints, deleteVertices, insertVertex, removeLines, setLayerLines, setLinePoints, translateVertices,
} from '../../src/modules/editor/lib/document-ops.ts';
import { drawing } from '../../src/modules/editor/lib/test-drawing.ts';
import { revisionOf, vertexIdsOf, withLayersFrom, type DraftDocument, type DraftLine } from './draft-document.ts';
import { applyTransactions, DraftConflict, diffDocuments, invertChanges, type DraftTransaction } from './draft-transactions.ts';

/** A repeatable stream of numbers from 0 up to 1. */
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function start(lineCount = 12, pointCount = 8): DraftDocument {
  const lines = Array.from({ length: lineCount }, (_, line): DraftLine => ({
    id: `road_left_edges:${line + 1}`,
    layer: 'road_left_edges',
    points: Array.from({ length: pointCount }, (_, at): LngLat => [at, line]),
    properties: { road_id: `way/${line}`, width: line },
    manual: false,
  }));
  return setLayerLines({ lines: {}, order: [], layers: [], nextId: 1 }, 'road_left_edges', lines);
}

const record = (before: DraftDocument, after: DraftDocument): DraftTransaction => ({
  operationId: `t:${revisionOf(before) + 1}`, operation: 'test', baseRevision: revisionOf(before), changes: diffDocuments(before, after),
});

/** One random edit with the editor's own operations. */
function edited(doc: DraftDocument, next: () => number): DraftDocument {
  const pick = () => doc.order[Math.floor(next() * doc.order.length)];
  const id = pick();
  const at = Math.floor(next() * (doc.lines[id].points.length - 1));
  switch (Math.floor(next() * 8)) {
    case 0: return translateVertices(doc, { [id]: [at], [pick()]: [0] }, next(), next());
    case 1: return insertVertex(doc, id, at, [next(), next()]);
    case 2: return deleteVertices(doc, { [id]: [at, at + 1] });
    case 3: return cutBetweenPoints(doc, id, { segment: at, fraction: 0.25 }, { segment: at, fraction: 0.75 });
    case 4: return addLine(doc, { layer: 'observed_road_edges', points: [[next(), 0], [next(), 1]], properties: {}, manual: true }).doc;
    case 5: return doc.order.length > 4 ? removeLines(doc, [id, pick()]) : doc;
    case 6: return setLinePoints(doc, id, doc.lines[id].points.toReversed());
    default: {
      const { width: _width, ...properties } = doc.lines[id].properties;
      return { ...doc, lines: { ...doc.lines, [id]: { ...doc.lines[id], properties: { ...properties, note: next() } } } };
    }
  }
}

describe('draft transactions', () => {
  it('records an edit that applies to the same drawing and inverts back, over many random edits', () => {
    const next = random(7);
    let doc = start();
    for (let turn = 0; turn < 200; turn++) {
      const after = edited(doc, next);
      const edit = record(doc, after);
      if (!edit.changes.length) continue;
      // Through JSON, as the server gets it.
      const applied = applyTransactions(doc, [JSON.parse(JSON.stringify(edit))]);
      expect(drawing(applied)).toEqual(drawing(after));
      expect(revisionOf(applied)).toBe(revisionOf(doc) + 1);
      for (const id of applied.order) {
        const ids = vertexIdsOf(applied.lines[id]);
        expect(ids).toHaveLength(applied.lines[id].points.length);
        expect(new Set(ids).size).toBe(ids.length);
      }
      const undone = applyTransactions(applied, [{ ...edit, baseRevision: revisionOf(applied), changes: invertChanges(edit.changes) }]);
      expect(drawing(undone)).toEqual(drawing(doc));
      for (const id of doc.order) expect(vertexIdsOf(undone.lines[id])).toEqual(vertexIdsOf(doc.lines[id]));
      // Carry on from either side, so later edits also run on drawings that have been undone.
      doc = turn % 3 ? applied : undone;
    }
    expect(revisionOf(doc)).toBeGreaterThan(130);
  });

  it('records only the vertex that moved, and leaves other lines as they are', () => {
    const doc = start();
    const moved = translateVertices(doc, { 'road_left_edges:3': [4] }, 0.5, 0);
    expect(diffDocuments(doc, moved)).toEqual([{
      type: 'MOVE_VERTICES', featureId: 'road_left_edges:3', vertices: [{ id: 'v4', before: [4, 2], after: [4.5, 2] }],
    }]);
    const applied = applyTransactions(doc, [record(doc, moved)]);
    expect(applied.lines['road_left_edges:3'].version).toBe(1);
    expect(applied.lines['road_left_edges:2']).toBe(doc.lines['road_left_edges:2']);
  });

  it('keeps vertex names when vertices are added and removed around them', () => {
    const doc = start();
    const id = 'road_left_edges:1';
    const longer = applyTransactions(doc, [record(doc, insertVertex(doc, id, 1, [1.5, 0.5]))]);
    expect(vertexIdsOf(longer.lines[id])).toEqual(['v0', 'v1', 'r1-0', 'v2', 'v3', 'v4', 'v5', 'v6', 'v7']);
    const shorter = applyTransactions(longer, [record(longer, deleteVertices(longer, { [id]: [0] }))]);
    expect(vertexIdsOf(shorter.lines[id])[0]).toBe('v1');
  });

  it('finds no change when only the objects are new', () => {
    const doc = start();
    expect(diffDocuments(doc, structuredClone(doc))).toEqual([]);
  });

  it('refuses an edit made on another revision or on other values, and applies none of it', () => {
    const doc = start();
    const before = structuredClone(doc);
    const edit = record(doc, translateVertices(doc, { 'road_left_edges:1': [0] }, 1, 0));
    expect(() => applyTransactions({ ...doc, revision: 4 }, [edit])).toThrow(DraftConflict);
    const elsewhere = translateVertices(doc, { 'road_left_edges:1': [0] }, 9, 0);
    expect(() => applyTransactions(elsewhere, [edit])).toThrow(DraftConflict);
    const removal = record(doc, removeLines(doc, ['road_left_edges:1']));
    expect(() => applyTransactions(elsewhere, [removal])).toThrow(DraftConflict);
    const second = { ...edit, baseRevision: 1 };
    expect(() => applyTransactions(doc, [edit, second])).toThrow(DraftConflict);
    expect(doc).toEqual(before);
  });

  it('records and inverts drafting objects', () => {
    const doc = start();
    const building = { id: 'b1', layer: 'engineering_buildings' as const, points: [[0, 0], [1, 0], [1, 1]] as LngLat[], properties: { height: 3 } };
    const added = applyTransactions(doc, [record(doc, { ...doc, drafting: { b1: building } })]);
    expect(added.drafting).toEqual({ b1: building });
    const edit = record(added, { ...added, drafting: { b1: { ...building, removed: true } } });
    const changed = applyTransactions(added, [edit]);
    expect(changed.drafting?.b1.removed).toBe(true);
    expect(() => applyTransactions({ ...added, drafting: {} }, [edit])).toThrow(DraftConflict);
    expect(applyTransactions(changed, [{ ...edit, baseRevision: 2, changes: invertChanges(edit.changes) }]).drafting).toEqual({ b1: building });
  });

  it('does not take layers that one side never loaded for removed lines', () => {
    const whole = setLayerLines(start(2), 'road_right_edges', [{
      id: 'road_right_edges:1', layer: 'road_right_edges', points: [[0, 9], [1, 9]], properties: {}, manual: false,
    }]);
    expect(diffDocuments(whole, withLayersFrom(start(2), whole))).toEqual([]);
  });
});
