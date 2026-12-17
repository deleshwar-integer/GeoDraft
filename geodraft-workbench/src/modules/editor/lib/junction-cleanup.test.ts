import { describe, expect, it } from 'vitest';
import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { addLine, emptyDocument } from './document-ops';
import { cleanJunctionTails } from './junction-cleanup';
import type { EditableLayerId } from './types';

const frame = localFrame([-88, 42]);
const xy = frame.toLngLat;

function fixture() {
  let doc = emptyDocument();
  return {
    get doc() { return doc; },
    add(layer: EditableLayerId, points: LngLat[], level = 0) {
      const added = addLine(doc, { layer, points, manual: false, properties: { level } });
      doc = added.doc;
      return added.id;
    },
  };
}

describe('junction tail cleanup', () => {
  it('closes a small shifted junction gap and trims the overshoot to the same point', () => {
    const f = fixture();
    const points = [xy(-20, 0), xy(-0.25, 0)];
    const moved = f.add('plat_boc_edges', points);
    const other = f.add('plat_boc_edges', [xy(0, -20), xy(0, 0.4)]);
    const parallel = f.add('plat_boc_edges', [xy(-20, -0.25), xy(1, -0.25)]);
    const distant = f.add('plat_boc_edges', [xy(1, -20), xy(1, 0.4)]);
    const cleaned = cleanJunctionTails(f.doc, [{ id: moved, points }]);
    expect(cleaned.lines[moved].points.at(-1)).toEqual(xy(0, 0));
    expect(cleaned.lines[other].points.at(-1)).toEqual(cleaned.lines[moved].points.at(-1));
    expect(cleaned.lines[parallel]).toBe(f.doc.lines[parallel]);
    expect(cleaned.lines[distant]).toBe(f.doc.lines[distant]);
  });

  it('only trims short same-layer and same-level tails near the edited junction', () => {
    const f = fixture();
    const reference = [xy(-20, 0), xy(1, 0)];
    const moved = f.add('plat_boc_edges', reference);
    const tail = f.add('plat_boc_edges', [xy(0, -20), xy(0, 1)]);
    const longCrossing = f.add('plat_boc_edges', [xy(-2, -20), xy(-2, 20)]);
    const otherLayer = f.add('plat_row_edges', [xy(0, -20), xy(0, 1)]);
    const otherLevel = f.add('plat_boc_edges', [xy(0, -20), xy(0, 1)], 1);
    const fragment = f.add('plat_boc_edges', [xy(0.5, -0.06), xy(0.5, 0.06)]);
    const remote = f.add('plat_boc_edges', [xy(-10, -20), xy(-10, 1)]);
    const cleaned = cleanJunctionTails(f.doc, [{ id: moved, points: reference }]);

    expect(cleaned.lines[moved].points.at(-1)).toEqual(xy(0, 0));
    expect(cleaned.lines[tail].points.at(-1)).toEqual(xy(0, 0));
    expect(cleaned.lines[fragment]).toBeUndefined();
    for (const id of [longCrossing, otherLayer, otherLevel, remote]) expect(cleaned.lines[id]).toBe(f.doc.lines[id]);
  });

  it('removes a tiny intersecting fragment without trimming the edited line', () => {
    const f = fixture();
    const points = [xy(-20, 0), xy(1, 0)];
    const moved = f.add('plat_boc_edges', points);
    const noise = f.add('plat_boc_edges', [xy(0, -0.05), xy(0, 0.05)]);
    const cleaned = cleanJunctionTails(f.doc, [{ id: moved, points }]);
    expect(cleaned.lines[moved]).toBe(f.doc.lines[moved]);
    expect(cleaned.lines[noise]).toBeUndefined();
  });

  it('keeps a fitted curve and trims the overlap at its tangent endpoint', () => {
    const f = fixture();
    const arc = [xy(0, 0), xy(1, 0.025), xy(2, 0.1), xy(4, 0.5)];
    const fitted = f.add('plat_boc_edges', arc);
    const tail = f.add('plat_boc_edges', [xy(-20, 0), xy(1, 0)]);
    const cleaned = cleanJunctionTails(f.doc, [{ id: fitted, points: arc, keepCurve: true }]);

    expect(cleaned.lines[fitted]).toBe(f.doc.lines[fitted]);
    expect(cleaned.lines[tail].points.at(-1)).toEqual(arc[0]);
  });
});
