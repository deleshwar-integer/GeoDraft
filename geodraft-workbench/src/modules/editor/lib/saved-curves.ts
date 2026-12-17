import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import type { EditorDocument, EditorLine } from './types';
import { arcThrough, radiusCurve, minimumCurveRadius } from './curves';

const same = (a: LngLat, b: LngLat) => a[0] === b[0] && a[1] === b[1];
export function savedCurves(line: EditorLine) {
  const stored = line.properties.corner_fit_arcs;
  if (!Array.isArray(stored)) return [];
  return stored.flatMap((arc, slot) => {
    if (!Array.isArray(arc) || arc.length < 3) return [];
    const start = line.points.findIndex((_, i) => i + arc.length <= line.points.length
      && arc.every((p, j) => Array.isArray(p) && p.length === 2 && p.every(v => typeof v === 'number' && Number.isFinite(v)) && same(line.points[i + j], p as LngLat)));
    return start < 0 ? [] : [{ slot, start, end: start + arc.length - 1, points: arc as LngLat[] }];
  });
}
export type CurveChange = { via: LngLat } | { radiusFt: number } | { endpoint: 'start' | 'end'; point: LngLat };
export function curveRadiusFt(points: LngLat[]) {
  const frame = localFrame(points[0]);
  const [x, y] = frame.toLocal(points.at(-1)!);
  const [vx, vy] = frame.toLocal(points[Math.floor(points.length / 2)]);
  const cross = x * vy - y * vx;
  if (Math.abs(cross) < 1e-10) return null;
  return Math.hypot(x, y) * Math.hypot(vx, vy) * Math.hypot(x - vx, y - vy) / (2 * Math.abs(cross)) / 0.3048;
}
export function changeSavedCurve(doc: EditorDocument, id: string, slot: number, change: CurveChange): EditorDocument {
  const line = doc.lines[id];
  if (!line) return doc;
  const curve = savedCurves(line).find(c => c.slot === slot);
  if (!curve) return doc;
  const oldStart = curve.points[0], oldEnd = curve.points.at(-1)!;
  let start = oldStart, end = oldEnd;
  if ('endpoint' in change) {
    if (change.endpoint === 'start') start = change.point; else end = change.point;
  }
  const middle = curve.points[Math.floor(curve.points.length / 2)];
  let arc: LngLat[];
  if ('radiusFt' in change) {
    if (!Number.isFinite(change.radiusFt) || change.radiusFt <= 0
      || change.radiusFt * 0.3048 + 1e-8 < minimumCurveRadius([start, end])) return doc;
    const frame = localFrame(start), [x, y] = frame.toLocal(end), [mx, my] = frame.toLocal(middle);
    arc = radiusCurve(start, end, { radius: String(Math.max(change.radiusFt * 0.3048, minimumCurveRadius([start, end]))), side: x * my - y * mx >= 0 ? 1 : -1 });
  } else {
    const via = 'via' in change ? change.via : middle;
    if ([start, end].some(p => Math.hypot(...localFrame(p).toLocal(via)) < 0.001)
      || Math.hypot(...localFrame(start).toLocal(end)) < 0.001) return doc;
    arc = arcThrough(start, via, end);
    if (arc.length < 4 || arc.some(p => !p.every(Number.isFinite))) return doc;
  }
  if (arc.length < 3) return doc;
  const arcs = [...line.properties.corner_fit_arcs as LngLat[][]]; arcs[slot] = arc;
  const lines = { ...doc.lines, [id]: { ...line,
    points: [...line.points.slice(0, curve.start), ...arc, ...line.points.slice(curve.end + 1)],
    properties: { ...line.properties, corner_fit_arcs: arcs },
  } };
  // Exact shared coordinates stay shared when an endpoint is stretched.
  if ('endpoint' in change) {
    const from = change.endpoint === 'start' ? oldStart : oldEnd;
    for (const otherId of doc.order) {
      if (otherId === id || doc.lines[otherId].layer !== line.layer) continue;
      const other = doc.lines[otherId];
      const points = other.points.map((p, i) => (i === 0 || i === other.points.length - 1) && same(p, from) ? change.point : p);
      if (points.some((p, i) => p !== other.points[i])) lines[otherId] = { ...other, points };
    }
  }
  return { ...doc, lines };
}
