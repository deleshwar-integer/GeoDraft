import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import { fitCorner } from './corner-fit';
import { addLine, emptyDocument } from './document-ops';

const frame = localFrame([0, 0]);
const xy = frame.toLngLat;
const edge = (points: [number, number][]) => ({ layer: 'plat_boc_edges' as const, points, properties: {}, manual: false });

describe('Corner Fit', () => {
  it('fits a quarter circle within two adjacent segments of one polyline', () => {
    const { doc, id } = addLine(emptyDocument(), edge([xy(-30, 0), xy(0, 0), xy(0, 30)]));
    const fit = fitCorner(doc, [
      { lineId: id, segment: 1, point: xy(0, 10) },
      { lineId: id, segment: 0, point: xy(-10, 0) },
    ], '40')!;
    expect(fit.apply).toBeTruthy();
    const radius = 40 * 0.3048;
    for (const point of fit.arc) {
      const [x, y] = frame.toLocal(point);
      expect(Math.hypot(x + radius, y - radius)).toBeCloseTo(radius, 5);
    }
    const result = fit.apply!();
    expect(result.doc.lines[id].points).toHaveLength(fit.arc.length + 2);
    expect(result.doc.lines[id].points).not.toContainEqual(xy(0, 0));
    expect(result.selected).toEqual([id]);
  });

  it('shares exact endpoints with trimmed independent edges', () => {
    const a = addLine(emptyDocument(), edge([xy(-30, 0), xy(0, 0)]));
    const b = addLine(a.doc, edge([xy(0, 0), xy(0, 30)]));
    const fit = fitCorner(b.doc, [
      { lineId: a.id, segment: 0, point: xy(-10, 0) },
      { lineId: b.id, segment: 0, point: xy(0, 10) },
    ], '')!;
    const result = fit.apply!();
    const curve = result.doc.lines[result.selected[0]];
    expect((curve.properties as Record<string, unknown>).corner_source_line_ids).toEqual([a.id, b.id]);
    expect(curve.points[0]).toEqual(result.doc.lines[a.id].points.at(-1));
    expect(curve.points.at(-1)).toEqual(result.doc.lines[b.id].points[0]);
  });
});

