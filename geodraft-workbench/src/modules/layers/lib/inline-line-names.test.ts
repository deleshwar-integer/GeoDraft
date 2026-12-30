import { describe, expect, it } from 'vitest';
import { inlineNames, labelsInBox, LINE_NAMES } from './inline-line-names';

describe('inline survey names', () => {
  it('uses the requested names and leaves parcel boundaries undecorated', () => {
    expect(LINE_NAMES).toEqual({ plat_row_edges: 'ROW', plat_boc_edges: 'BOC', plat_eoc_edges: 'EOP' });
    expect(LINE_NAMES.parcels).toBeUndefined();
  });
  it('centres a name inside its line gap without changing the path', () => {
    const points = [[0, 0], [100, 0]] as const;
    expect(inlineNames(points)).toEqual({ dashArray: '30 40 30 0', labels: [{ x: 50, y: 0, angle: 0 }] });
    expect(points).toEqual([[0, 0], [100, 0]]);
  });
  it('repeats names at the middle of the dash gaps', () => {
    expect(inlineNames([[0, 0], [500, 0]])).toEqual({ dashArray: '200 40', labels: [
      { x: 220, y: 0, angle: 0 }, { x: 460, y: 0, angle: 0 },
    ] });
  });
  it('never ends a line inside a gap, which would look like a break where two lines join', () => {
    for (let total = 260; total < 3000; total += 7) {
      const { dashArray, labels } = inlineNames([[0, 0], [total, 0]]), [dash, gap] = dashArray!.split(' ').map(Number);
      const last = total % (dash + gap);
      expect(last <= dash + 1e-6 || last > dash + gap - 1e-6).toBe(true);
      expect(labels).toHaveLength(Math.floor(total / (dash + gap) + 1e-9));
    }
    expect(inlineNames([[0, 0], [460, 0]])).toEqual({ dashArray: '210 40', labels: [{ x: 230, y: 0, angle: 0 }] });
  });
  it('follows bends and keeps names upright on reversed lines', () => {
    const result = inlineNames([[300, 0], [300, 100], [0, 100]]);
    expect(result.labels).toEqual([{ x: 180, y: 100, angle: 0 }]);
  });
  it('omits labels on empty, zero-length and short paths', () => {
    for (const points of [[], [[0, 0], [0, 0]], [[0, 0], [60, 0]]] as const) {
      expect(inlineNames(points)).toEqual({ dashArray: undefined, labels: [] });
    }
  });
});

describe('labelsInBox', () => {
  it('keeps only the names on or near the screen, so a long line at high zoom builds a handful', () => {
    const { labels } = inlineNames([[0, 0], [1_000_000, 0]]);
    expect(labels.length).toBeGreaterThan(4000);
    const shown = labelsInBox(labels, { minX: -500, minY: -500, maxX: 2500, maxY: 1500 });
    expect(shown.map(label => label.x)).toEqual([220, 460, 700, 940, 1180, 1420, 1660, 1900, 2140, 2380]);
  });

  it('includes names on the edge and leaves the labels untouched', () => {
    const labels = [{ x: 0, y: 0, angle: 0 }, { x: 10, y: 5, angle: 0 }, { x: 11, y: 5, angle: 0 }];
    expect(labelsInBox(labels, { minX: 0, minY: 0, maxX: 10, maxY: 5 })).toEqual(labels.slice(0, 2));
    expect(labels).toHaveLength(3);
  });
});
