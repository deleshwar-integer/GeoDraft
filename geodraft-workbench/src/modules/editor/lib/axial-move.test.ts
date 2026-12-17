import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../shared/types/geo';
import { projectOntoAxis, slideAxis, snapAlongAxis, type Planar } from './axial-move';
import { addLine, emptyDocument } from './document-ops';
import type { EditorLine } from './types';

/** Identity projection: tests work directly in planar units. */
const planar: Planar = { toXY: ([x, y]) => [x, y], toLngLat: ([x, y]) => [x, y] };
const line = (layer: EditorLine['layer'], points: LngLat[]) => ({ layer, points, properties: {}, manual: false });
const visible = new Set(['plat_row_edges', 'plat_boc_edges', 'observed_road_edges']);

function twoParallel() {
  const first = addLine(emptyDocument(), line('plat_row_edges', [[0, 10], [50, 10], [100, 10]]));
  const second = addLine(first.doc, line('plat_boc_edges', [[0, 0], [100, 0]]));
  return { doc: second.doc, row: first.id, boc: second.id };
}

describe('slideAxis', () => {
  it('holds a whole measured line to its own direction', () => {
    const { doc, row } = twoParallel();
    const axis = slideAxis(doc, { [row]: [0, 1, 2] }, row, 1, planar)!;
    expect(axis.unit).toEqual([1, 0]);
    expect(projectOntoAxis(axis, [70, 25])).toEqual([70, 10]);
  });

  it('extends a lone end vertex along its end segment', () => {
    const { doc, row } = twoParallel();
    expect(slideAxis(doc, { [row]: [0] }, row, 0, planar)?.unit).toEqual([-1, 0]);
    expect(slideAxis(doc, { [row]: [2] }, row, 2, planar)?.unit).toEqual([1, 0]);
  });

  it('constrains interior points while leaving unmeasured layers free', () => {
    const { doc, row } = twoParallel();
    const axis = slideAxis(doc, { [row]: [1] }, row, 1, planar)!;
    expect(projectOntoAxis(axis, [70, 25])).toEqual([70, 10]);
    expect(projectOntoAxis(axis, [30, -5])).toEqual([30, 10]);
    const hand = addLine(doc, line('observed_road_edges', [[0, 0], [5, 5]]));
    expect(slideAxis(hand.doc, { [hand.id]: [0, 1] }, hand.id, 0, planar)).toBeNull();
  });
});

describe('snapAlongAxis', () => {
  it('stops where the axis crosses another line, with no sideways shift', () => {
    const { doc, row } = twoParallel();
    const cross = addLine(doc, line('plat_boc_edges', [[120, -20], [124, 40]]));
    const axis = slideAxis(cross.doc, { [row]: [2] }, row, 2, planar)!;
    const snapped = snapAlongAxis(cross.doc, visible, axis, projectOntoAxis(axis, [119, 14]), planar, 8, new Set([row]))!;
    expect(snapped[1]).toBe(10);
    expect(snapped[0]).toBeCloseTo(122);
  });

  it('takes a nearby vertex at its foot on the axis, not the vertex itself', () => {
    const { doc, row } = twoParallel();
    const other = addLine(doc, line('plat_boc_edges', [[130, 13], [130, 60]]));
    const axis = slideAxis(other.doc, { [row]: [0, 1, 2] }, row, 2, planar)!;
    expect(snapAlongAxis(other.doc, visible, axis, [127, 10], planar, 8, new Set([row]))).toEqual([130, 10]);
  });

  it('ignores geometry that would need a sideways move', () => {
    const { doc, row } = twoParallel();
    const axis = slideAxis(doc, { [row]: [0, 1, 2] }, row, 1, planar)!;
    expect(snapAlongAxis(doc, visible, axis, [50, 10], planar, 8, new Set([row]))).toBeUndefined();
  });
});
