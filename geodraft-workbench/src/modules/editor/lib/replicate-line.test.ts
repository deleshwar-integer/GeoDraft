import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../shared/types/geo';
import { fittedArcInterior } from './handles';
import { replicateLine } from './replicate-line';
import type { EditorLine } from './types';

const points: LngLat[] = [[0, 0], [0.001, 0.001], [0.002, 0]];
const line: EditorLine = {
  id: 'edge', layer: 'plat_boc_edges', points, manual: false, properties: { corner_fit_arcs: [points] },
};

describe('replicating a fitted road edge', () => {
  it('mirrors the curve across two axis points and retains CAD arc samples', () => {
    const copy = replicateLine(line, 'mirror', [0, 0], [0, 0.003])!;
    expect(copy.points[1][0]).toBeCloseTo(-0.001, 10);
    expect(copy.points[1][1]).toBeCloseTo(0.001, 10);
    expect(copy.properties.corner_fit_arcs).toEqual([copy.points]);
    expect(copy.layer).toBe('plat_boc_edges');
    expect(line.points).toEqual(points);
    expect([...fittedArcInterior({ id: 'copy', ...copy })]).toEqual([1]);
  });

  it('uses the exact clicked destination for the copied anchor', () => {
    const destination: LngLat = [0.003, 0.004];
    expect(replicateLine(line, 'copy', points[0], destination)?.points[0]).toEqual(destination);
    expect(replicateLine(line, 'mirror', points[0], points[0])).toBeNull();
  });
});
