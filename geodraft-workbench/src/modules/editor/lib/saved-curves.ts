import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import type { EditorDocument, EditorLine } from './types';
import { arcThrough, radiusCurve, minimumCurveRadius } from './curves';
import { controlsOf, shapedArcs, SHAPE_CONTROLS } from './shaped-curve';

const same = (a: LngLat, b: LngLat) => a[0] === b[0] && a[1] === b[1];
export interface SavedCurve {
  /** Its first arc in `corner_fit_arcs`. */
  slot: number;
  start: number;
  end: number;
  points: LngLat[];
  /** Arcs it is made of: one, or several when it was shaped with the side handles. */
  arcs: number;
  /** The five points a shaped curve runs through. */
  controls?: LngLat[];
}

const isPoint = (p: unknown): p is LngLat => Array.isArray(p) && p.length === 2 && p.every(v => typeof v === 'number' && Number.isFinite(v));

/** The curves of a line that still have the geometry they were saved with. */
export function savedCurves(line: EditorLine): SavedCurve[] {
  const stored = line.properties.corner_fit_arcs;
  if (!Array.isArray(stored)) return [];
  const arcs = stored.flatMap((arc, slot): SavedCurve[] => {
    if (!Array.isArray(arc) || arc.length < 3 || !arc.every(isPoint)) return [];
    const start = line.points.findIndex((_, i) => i + arc.length <= line.points.length && arc.every((p, j) => same(line.points[i + j], p)));
    return start < 0 ? [] : [{ slot, start, end: start + arc.length - 1, points: arc, arcs: 1 }];
  });
  const shapes = line.properties.shaped_curves;
  if (!Array.isArray(shapes)) return arcs;
  let curves = arcs;
  for (const controls of shapes as unknown[]) {
    if (!Array.isArray(controls) || controls.length !== SHAPE_CONTROLS || !controls.every(isPoint)) continue;
    const at = controls.map(control => line.points.findIndex(p => same(p, control)));
    if (at.some((index, i) => index < 0 || (i > 0 && index <= at[i - 1]))) continue;
    const parts = curves.filter(curve => curve.start >= at[0] && curve.end <= at[SHAPE_CONTROLS - 1]);
    // Every piece must still be there, one after the other, or the arcs count on their own.
    if (!parts.length || parts[0].start !== at[0] || parts.at(-1)!.end !== at[SHAPE_CONTROLS - 1]
      || parts.some((part, i) => i > 0 && (part.start !== parts[i - 1].end || part.slot !== parts[i - 1].slot + 1))) continue;
    const shaped: SavedCurve = { slot: parts[0].slot, start: at[0], end: at[SHAPE_CONTROLS - 1],
      points: line.points.slice(at[0], at[SHAPE_CONTROLS - 1] + 1), arcs: parts.length, controls };
    curves = curves.flatMap(curve => curve === parts[0] ? [shaped] : parts.includes(curve) ? [] : [curve]);
  }
  return curves;
}

/** `control` 1 and 3 are the side handles left and right of the middle one. */
export type CurveChange = { via: LngLat } | { control: 1 | 3; point: LngLat } | { radiusFt: number } | { endpoint: 'start' | 'end'; point: LngLat };

/** The points a curve's three inner handles stand on. */
export const curveControls = (curve: SavedCurve): LngLat[] => curve.controls ?? controlsOf(curve.points);

/** The next point of the edge before and after a curve, on its own line or on one that shares the end. */
function legsOf(doc: EditorDocument, line: EditorLine, curve: SavedCurve) {
  const beyond = (index: number, inside: LngLat | undefined) => {
    if (inside) return inside;
    const at = line.points[index];
    for (const id of doc.order) {
      const other = doc.lines[id];
      if (id === line.id || other.layer !== line.layer || other.points.length < 2) continue;
      if (same(other.points[0], at)) return other.points[1];
      if (same(other.points.at(-1)!, at)) return other.points.at(-2)!;
    }
  };
  return { before: beyond(curve.start, line.points[curve.start - 1]), after: beyond(curve.end, line.points[curve.end + 1]) };
}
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
  let arcs: LngLat[][], controls: LngLat[] | undefined;
  if ('radiusFt' in change) {
    if (!Number.isFinite(change.radiusFt) || change.radiusFt <= 0
      || change.radiusFt * 0.3048 + 1e-8 < minimumCurveRadius([start, end])) return doc;
    const frame = localFrame(start), [x, y] = frame.toLocal(end), [mx, my] = frame.toLocal(middle);
    arcs = [radiusCurve(start, end, { radius: String(Math.max(change.radiusFt * 0.3048, minimumCurveRadius([start, end]))), side: x * my - y * mx >= 0 ? 1 : -1 })];
  } else if (curve.controls || 'control' in change) {
    controls = [...curveControls(curve)];
    if ('control' in change) controls[change.control] = change.point;
    else if ('via' in change) controls[2] = change.via;
    else {
      // The inner handles follow a moved end, less the further away they are, so the shape stretches evenly.
      const last = SHAPE_CONTROLS - 1, from = change.endpoint === 'start' ? oldStart : oldEnd;
      controls = controls.map((p, i): LngLat => {
        const share = change.endpoint === 'start' ? 1 - i / last : i / last;
        return share === 1 ? change.point : [p[0] + share * (change.point[0] - from[0]), p[1] + share * (change.point[1] - from[1])];
      });
    }
    const shaped = shapedArcs(controls, legsOf(doc, line, curve), curve.points);
    if (!shaped) return doc;
    arcs = shaped;
  } else {
    const via = 'via' in change ? change.via : middle;
    if ([start, end].some(p => Math.hypot(...localFrame(p).toLocal(via)) < 0.001)
      || Math.hypot(...localFrame(start).toLocal(end)) < 0.001) return doc;
    const arc = arcThrough(start, via, end);
    if (arc.length < 4) return doc;
    arcs = [arc];
  }
  if (arcs.some(arc => arc.length < 3 || arc.some(p => !p.every(Number.isFinite)))) return doc;
  const points = arcs.flatMap((arc, i) => i ? arc.slice(1) : arc);
  const stored = [...line.properties.corner_fit_arcs as LngLat[][]];
  stored.splice(slot, curve.arcs, ...arcs);
  const old = Array.isArray(line.properties.shaped_curves) ? line.properties.shaped_curves as LngLat[][] : [];
  const shapes = [...old.filter(shape => shape !== curve.controls), ...(controls ? [controls] : [])];
  const { shaped_curves: _shapes, ...properties } = line.properties;
  const lines = { ...doc.lines, [id]: { ...line,
    points: [...line.points.slice(0, curve.start), ...points, ...line.points.slice(curve.end + 1)],
    properties: { ...properties, corner_fit_arcs: stored, ...(shapes.length && { shaped_curves: shapes }) },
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
