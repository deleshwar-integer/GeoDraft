import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../shared/types/geo';
import {
  addLine, cutBetweenPoints, deleteVertices, emptyDocument, insertVertex, mergeVertices, pruneSelection, removeLines,
  setLayerLines, splitAtSegment, toggleVertex, touchedLineIds, translateVertices,
} from './document-ops';
import type { EditorLine } from './types';

const line = (layer: EditorLine['layer'], points: LngLat[]) => ({ layer, points, properties: { road_id: 'way/1' }, manual: false });
const A: LngLat[] = [[0, 0], [1, 0], [2, 0], [3, 0]];

function documentWithTwoLines() {
  const doc = setLayerLines(emptyDocument(), 'road_left_edges', [line('road_left_edges', A), line('road_left_edges', [[0, 5], [1, 5]])]);
  const [first, second] = doc.order;
  return { doc, first, second };
}

describe('document operations', () => {
  it('keeps both ends when cutting two points within a two-vertex line', () => {
    const { doc, id } = addLine(emptyDocument(), line('plat_boc_edges', [[0, 0], [4, 0]]));
    const cut = cutBetweenPoints(doc, id, { segment: 0, fraction: 0.75 }, { segment: 0, fraction: 0.25 });
    expect(cut.order.map(key => cut.lines[key].points)).toEqual([[[0, 0], [1, 0]], [[3, 0], [4, 0]]]);
    expect(cut.order.map(key => cut.lines[key].layer)).toEqual(['plat_boc_edges', 'plat_boc_edges']);
  });

  it('assigns ids when a layer loads and records the layer', () => {
    const { doc, first, second } = documentWithTwoLines();
    expect(first).not.toBe(second);
    expect(doc.layers).toEqual(['road_left_edges']);
    expect(doc.nextId).toBe(3);
  });

  it('replaces only the lines of the reloaded layer', () => {
    const { doc } = documentWithTwoLines();
    const withOther = setLayerLines(doc, 'road_right_edges', [line('road_right_edges', [[0, 9], [1, 9]])]);
    const reloaded = setLayerLines(withOther, 'road_left_edges', []);
    expect(reloaded.order).toHaveLength(1);
    expect(reloaded.lines[reloaded.order[0]].layer).toBe('road_right_edges');
  });

  it('adds a line and keeps unchanged lines identical', () => {
    const { doc, first } = documentWithTwoLines();
    const { doc: next, id } = addLine(doc, { ...line('observed_road_edges', [[0, 1], [1, 1]]), manual: true });
    expect(next.lines[id].manual).toBe(true);
    expect(next.lines[first]).toBe(doc.lines[first]);
    // The engine's own lines of that layer may still be on their way.
    expect(next.layers).toEqual(['road_left_edges']);
  });

  it('moves only the listed vertices', () => {
    const { doc, first, second } = documentWithTwoLines();
    const next = translateVertices(doc, { [first]: [1, 2] }, 0.5, -0.25);
    expect(next.lines[first].points).toEqual([[0, 0], [1.5, -0.25], [2.5, -0.25], [3, 0]]);
    expect(next.lines[second]).toBe(doc.lines[second]);
  });

  it('inserts a vertex after the given index and rejects bad indexes', () => {
    const { doc, first } = documentWithTwoLines();
    expect(insertVertex(doc, first, 1, [1.5, 0.2]).lines[first].points).toEqual([[0, 0], [1, 0], [1.5, 0.2], [2, 0], [3, 0]]);
    expect(insertVertex(doc, first, 3, [9, 9])).toBe(doc);
    expect(insertVertex(doc, 'missing', 0, [9, 9])).toBe(doc);
  });

  it('deletes vertices and removes a line left with fewer than two', () => {
    const { doc, first, second } = documentWithTwoLines();
    const next = deleteVertices(doc, { [first]: [0, 3], [second]: [0] });
    expect(next.lines[first].points).toEqual([[1, 0], [2, 0]]);
    expect(next.lines[second]).toBeUndefined();
    expect(next.order).toEqual([first]);
  });

  describe('splitAtSegment', () => {
    it('cuts a line into two and keeps the first id', () => {
      const { doc, first, second } = documentWithTwoLines();
      const next = splitAtSegment(doc, first, 1);
      expect(next.lines[first].points).toEqual([[0, 0], [1, 0]]);
      const added = next.order.find(id => ![first, second].includes(id))!;
      expect(next.lines[added].points).toEqual([[2, 0], [3, 0]]);
      expect(next.order).toEqual([first, added, second]);
      expect(next.lines[added].properties).toEqual({ road_id: 'way/1' });
    });

    it('trims instead of splitting when a part would have one vertex', () => {
      const { doc, first } = documentWithTwoLines();
      expect(splitAtSegment(doc, first, 0).lines[first].points).toEqual([[1, 0], [2, 0], [3, 0]]);
      expect(splitAtSegment(doc, first, 2).lines[first].points).toEqual([[0, 0], [1, 0], [2, 0]]);
    });

    it('removes a two-point line cut in the middle', () => {
      const { doc, second } = documentWithTwoLines();
      expect(splitAtSegment(doc, second, 0).lines[second]).toBeUndefined();
    });
  });

  it('removes lines by id', () => {
    const { doc, first, second } = documentWithTwoLines();
    expect(removeLines(doc, [first]).order).toEqual([second]);
    expect(removeLines(doc, ['nope'])).toBe(doc);
  });

  describe('selection helpers', () => {
    it('drops selected lines and vertices that no longer exist', () => {
      const { doc, first } = documentWithTwoLines();
      const pruned = pruneSelection(doc, { lineIds: [first, 'gone'], vertices: { [first]: [1, 9], gone: [0] } });
      expect(pruned).toEqual({ lineIds: [first], vertices: { [first]: [1] } });
    });

    it('toggles and merges vertex selections', () => {
      expect(toggleVertex({}, 'a', 2)).toEqual({ a: [2] });
      expect(toggleVertex({ a: [2] }, 'a', 2)).toEqual({});
      expect(toggleVertex({ a: [3] }, 'a', 1)).toEqual({ a: [1, 3] });
      expect(mergeVertices({ a: [1, 3] }, { a: [2, 3], b: [0] })).toEqual({ a: [1, 2, 3], b: [0] });
    });

    it('lists the lines that show handles', () => {
      expect(touchedLineIds({ lineIds: ['a'], vertices: { a: [0], b: [1] } })).toEqual(['a', 'b']);
    });
  });
});
