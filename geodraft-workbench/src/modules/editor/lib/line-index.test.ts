import type L from 'leaflet';
import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../shared/types/geo';
import { addLine, emptyDocument, insertVertex, removeLines, translateVertices } from './document-ops';
import { LineIndex } from './line-index';
import { nearestVertex, snapVertex } from './snap-vertex';
import type { EditableLayerId, EditorDocument } from './types';

/** Web Mercator as Leaflet projects it, without a map element. */
function mapAt(zoom: number) {
  const scale = 256 * 2 ** zoom;
  const point = (x: number, y: number) => ({ x, y, distanceTo: (other: { x: number; y: number }) => Math.hypot(other.x - x, other.y - y) });
  return {
    getZoom: () => zoom,
    project: (at: [number, number] | { lat: number; lng: number }) => {
      const [lat, lng] = Array.isArray(at) ? at : [at.lat, at.lng];
      return point((lng + 180) / 360 * scale, (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * scale);
    },
    unproject: ([x, y]: [number, number]) => ({ lng: x / scale * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * y / scale))) * 180 / Math.PI }),
  } as unknown as L.Map;
}

/** Repeatable random numbers in 0..1. */
function random(seed: number) {
  return () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
}

const LAYERS: EditableLayerId[] = ['plat_boc_edges', 'plat_row_edges', 'road_centerlines'];
const visible = new Set<string>(['plat_boc_edges', 'road_centerlines']);

function drawing(next: () => number, lines: number): EditorDocument {
  let doc = emptyDocument();
  for (let i = 0; i < lines; i++) {
    let [x, y] = [-80.85 + next() * 0.01, 35.23 + next() * 0.01];
    const points = Array.from({ length: 2 + Math.floor(next() * 60) }, (): LngLat => {
      x += (next() - 0.5) * 2e-4;
      y += (next() - 0.5) * 2e-4;
      return [x, y];
    });
    doc = addLine(doc, { layer: LAYERS[i % 3], points, properties: {}, manual: false }).doc;
  }
  return doc;
}

describe('line index', () => {
  it('snaps to the same vertex as a search of the whole drawing, through edits', () => {
    const next = random(7);
    const index = new LineIndex();
    let doc = drawing(next, 150);
    let hits = 0;
    for (let step = 0; step < 200; step++) {
      const id = doc.order[Math.floor(next() * doc.order.length)];
      if (step % 5 === 1) doc = translateVertices(doc, { [id]: [0, 1] }, (next() - 0.5) * 1e-3, (next() - 0.5) * 1e-3);
      if (step % 5 === 2) doc = insertVertex(doc, id, 0, [-80.85 + next() * 0.01, 35.23 + next() * 0.01]);
      if (step % 25 === 3) doc = removeLines(doc, [id]);
      if (step % 25 === 4) doc = addLine(doc, { ...doc.lines[doc.order[0]], points: [[-80.85, 35.23], [-80.84, 35.24]] }).doc;
      const line = doc.lines[doc.order[Math.floor(next() * doc.order.length)]];
      const [lng, lat] = line.points[Math.floor(next() * line.points.length)];
      const map = mapAt(14 + step % 9);
      const cursor = { lng: lng + (next() - 0.5) * 2e-5, lat: lat + (next() - 0.5) * 2e-5 } as L.LatLng;
      const excluded = step % 2 ? new Set([line.id]) : undefined;
      const expected = nearestVertex(map, doc, visible, cursor, excluded);
      expect(snapVertex(map, index, doc, visible, cursor, excluded)).toBe(expected);
      if (expected) hits++;
    }
    expect(hits).toBeGreaterThan(65);
  });

  it('returns only the lines near the box, in drawing order', () => {
    const doc = drawing(random(3), 300);
    const { points } = doc.lines[doc.order[120]];
    const [x, y] = points[1];
    const { order } = new LineIndex().near(doc, { minX: x, minY: y, maxX: x, maxY: y });
    expect(order).toContain(doc.order[120]);
    expect(order.length).toBeLessThan(30);
    expect(order).toEqual(doc.order.filter(id => order.includes(id)));
  });

  it('answers for the new drawing only, after another run is opened, everything moved or the run is closed', () => {
    const index = new LineIndex();
    const everywhere = { minX: -180, minY: -90, maxX: 180, maxY: 90 };
    const [first, second] = [drawing(random(3), 120), drawing(random(4), 40)];
    const moved = translateVertices(first, Object.fromEntries(first.order.map(id => [id, [0, 1]])), 1e-3, 0);
    for (const doc of [first, second, first, moved, emptyDocument(), second]) {
      expect(index.near(doc, everywhere).order).toEqual(doc.order);
      for (const id of doc.order) {
        const [x, y] = doc.lines[id].points[0];
        expect(index.near(doc, { minX: x, minY: y, maxX: x, maxY: y }).order).toContain(id);
      }
    }
  });

  it('finds the middle of a long line whose vertices are all far away', () => {
    const { doc, id } = addLine(emptyDocument(), { layer: 'plat_boc_edges', points: [[0, 0], [1, 1]], properties: {}, manual: false });
    const index = new LineIndex();
    expect(index.near(doc, { minX: 0.5, minY: 0.5, maxX: 0.5, maxY: 0.5 }).order).toEqual([id]);
    expect(index.near(doc, { minX: 2, minY: 2, maxX: 3, maxY: 3 }).order).toEqual([]);
  });
});
