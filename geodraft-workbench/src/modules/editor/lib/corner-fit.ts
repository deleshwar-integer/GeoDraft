import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { arcThrough } from './curves';
import { addLine, setLinePoints } from './document-ops';
import type { EditorDocument } from './types';

export interface CornerPick {
  lineId: string;
  segment: number;
  point: LngLat;
}

const cross = (a: Point2, b: Point2) => a[0] * b[1] - a[1] * b[0];
const dot = (a: Point2, b: Point2) => a[0] * b[0] + a[1] * b[1];
const minus = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const FT = 0.3048;

export function fitCorner(doc: EditorDocument, picks: readonly CornerPick[], radiusFt: string) {
  if (picks.length !== 2) return null;
  const [first, second] = picks;
  const a = doc.lines[first.lineId];
  const b = doc.lines[second.lineId];
  if (!a || !b || a.layer !== b.layer) return null;
  const same = a.id === b.id;
  if (same && Math.abs(first.segment - second.segment) !== 1) return null;

  const frame = localFrame(first.point);
  const legs = picks.map(({ lineId, segment, point }) => {
    const line = doc.lines[lineId];
    const from = frame.toLocal(line.points[segment]);
    const to = frame.toLocal(line.points[segment + 1]);
    const delta = minus(to, from);
    const length = Math.hypot(...delta);
    return { line, segment, from, to, point: frame.toLocal(point), direction: delta.map(v => v / length) as Point2 };
  });
  const [left, right] = legs;
  const turn = cross(left.direction, right.direction);
  if (!Number.isFinite(turn) || Math.abs(turn) < 0.05) return null;
  const along = cross(minus(right.from, left.from), right.direction) / turn;
  const corner: Point2 = [left.from[0] + along * left.direction[0], left.from[1] + along * left.direction[1]];

  const rays = legs.map(leg => {
    const forward = dot(minus(leg.point, corner), leg.direction) >= 0;
    const ray: Point2 = forward ? leg.direction : [-leg.direction[0], -leg.direction[1]];
    const outer = forward ? leg.to : leg.from;
    const inner = forward ? leg.from : leg.to;
    const cornerIndex = leg.segment + Number(!forward);
    const terminal = forward ? cornerIndex === 0 : cornerIndex === leg.line.points.length - 1;
    const available = dot(minus(outer, corner), ray);
    return { ...leg, forward, ray, cornerIndex, terminal, available, near: dot(minus(inner, corner), ray) };
  });
  if (same) {
    if (rays[0].cornerIndex !== rays[1].cornerIndex) return null;
  } else if (rays.some(ray => !ray.terminal)) return null;
  if (rays.some(ray => ray.available <= 0)) return null;

  const half = Math.acos(Math.max(-1, Math.min(1, dot(rays[0].ray, rays[1].ray)))) / 2;
  const maxFt = Math.min(...rays.map(ray => ray.available)) * 0.999999 * Math.tan(half) / FT;
  const autoFt = Math.min(maxFt * 0.95, Math.max(0.1,
    rays.reduce((sum, ray) => sum + dot(minus(ray.point, corner), ray.ray), 0) / 2 * Math.tan(half) / FT));
  const chosenFt = radiusFt.trim() === '' ? autoFt : Number(radiusFt);
  if (!Number.isFinite(chosenFt) || chosenFt <= 0 || chosenFt > maxFt) {
    return { autoFt, maxFt, chosenFt, arc: [], apply: null };
  }

  const radius = chosenFt * FT;
  const setback = radius / Math.tan(half);
  const arcEnd = rays.map(({ ray }) => frame.toLngLat(corner[0] + ray[0] * setback, corner[1] + ray[1] * setback));
  const bow = radius * (1 - Math.sin(half)) / (Math.sin(2 * half));
  const via = frame.toLngLat(corner[0] + (rays[0].ray[0] + rays[1].ray[0]) * bow,
    corner[1] + (rays[0].ray[1] + rays[1].ray[1]) * bow);
  const arc = arcThrough(arcEnd[0], via, arcEnd[1]);
  const dedupe = (points: LngLat[]) => points.filter((p, i) =>
    !i || p[0] !== points[i - 1][0] || p[1] !== points[i - 1][1]);

  function apply() {
    if (same) {
      const before = Math.min(first.segment, second.segment);
      const ordered = first.segment < second.segment ? arc : [...arc].reverse();
      const points = dedupe([...a.points.slice(0, before + 1), ...ordered, ...a.points.slice(before + 2)]);
      const next = setLinePoints(doc, a.id, points);
      const arcs = a.properties.corner_fit_arcs;
      const properties = { ...a.properties, corner_fit_arcs: [...(Array.isArray(arcs) ? arcs : []), ordered] };
      return { doc: { ...next, lines: { ...next.lines, [a.id]: { ...next.lines[a.id], properties } } }, selected: [a.id] };
    }
    let next = doc;
    rays.forEach(({ line, segment, forward, near }, index) => {
      const tangent = arcEnd[index];
      const keepInner = setback < near;
      const points = forward ? [tangent, ...line.points.slice(segment + Number(!keepInner))]
        : [...line.points.slice(0, segment + 1 + Number(keepInner)), tangent];
      next = setLinePoints(next, line.id, dedupe(points));
    });
    const inserted = addLine(next, { layer: a.layer, points: arc, properties: { source: 'manual_corner_fit', corner_fit_arcs: [arc], corner_source_line_ids: [a.id, b.id] }, manual: false });
    return { doc: inserted.doc, selected: [inserted.id] };
  }
  return { autoFt, maxFt, chosenFt, arc, apply };
}
