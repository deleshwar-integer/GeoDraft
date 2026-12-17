import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { removeLines, setLinePoints } from './document-ops';
import type { EditorDocument, EditorLine } from './types';

const MAX_TAIL_M = 2;
const MAX_JOIN_GAP_M = 0.75;
const MAX_FRAGMENT_M = 0.25;
const SHIFT_JOIN_ZONE_M = 6;
const EPS = 0.005;
const minus = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const cross = (a: Point2, b: Point2) => a[0] * b[1] - a[1] * b[0];

export interface JunctionReference {
  id: string;
  points: LngLat[];
  /** Keep a fitted arc intact while trimming tails on the edges it meets. */
  keepCurve?: boolean;
}

function pathInFrame(points: LngLat[], project: (point: LngLat) => Point2) {
  const xy = points.map(project);
  const segments = [];
  let length = 0;
  for (let i = 0; i + 1 < xy.length; i++) {
    const start = xy[i];
    const vector = minus(xy[i + 1], start);
    const size = Math.hypot(...vector);
    if (size > EPS) segments.push({ index: i, start, vector, size, station: length });
    length += size;
  }
  return { length, segments };
}

interface TrimPoint {
  index: number;
  fraction: number;
  station: number;
  point: LngLat;
}

interface Trim {
  start?: TrimPoint;
  end?: TrimPoint;
  discard?: boolean;
}

function sameLayerAndLevel(a: EditorLine, b: EditorLine) {
  return a.layer === b.layer && (a.properties.level == null || b.properties.level == null
    || String(a.properties.level) === String(b.properties.level));
}

/** Remove only short tails that extend past a junction formed by the edited path. */
export function cleanJunctionTails(doc: EditorDocument, references: readonly JunctionReference[]) {
  const trims = new Map<string, Trim>();
  const nearJoins: { a: string; b: string; first: TrimPoint; second: TrimPoint; aLength: number; bLength: number; gap: number }[] = [];
  const protectedIds = new Set(references.filter(reference => reference.keepCurve).map(reference => reference.id));

  function mark(id: string, hit: TrimPoint, length: number, only?: 'start' | 'end') {
    if (protectedIds.has(id)) return;
    const before = hit.station;
    const after = length - before;
    if (length > MAX_FRAGMENT_M && Math.min(before, after) >= -EPS && Math.min(before, after) <= EPS) return;
    let trim = trims.get(id);
    if (!trim) {
      trim = {};
      trims.set(id, trim);
    }
    if (length <= MAX_FRAGMENT_M) trim.discard = true;
    else if (only !== 'end' && before <= MAX_TAIL_M && after >= 0.35 && (only === 'start' || before <= after)) {
      if (!trim.start || before > trim.start.station) trim.start = hit;
    } else if (only !== 'start' && after <= MAX_TAIL_M && before >= 0.35) {
      if (!trim.end || before < trim.end.station) trim.end = hit;
    }
  }

  for (const reference of references) {
    const source = doc.lines[reference.id];
    if (!source || reference.points.length < 2) continue;
    const frame = localFrame(reference.points[0]);
    const input = pathInFrame(reference.points, frame.toLocal);
    const junctionSegments = input.segments.filter(segment => reference.keepCurve
      || segment.station < SHIFT_JOIN_ZONE_M || input.length - segment.station - segment.size < SHIFT_JOIN_ZONE_M);
    if (!junctionSegments.length) continue;

    for (const id of doc.order) {
      if (id === source.id || protectedIds.has(id)) continue;
      const line = doc.lines[id];
      if (!sameLayerAndLevel(source, line)) continue;
      const candidate = pathInFrame(line.points, frame.toLocal);
      if (reference.keepCurve) {
        const ends = [
          [reference.points[0], reference.points[1]],
          [reference.points.at(-1)!, reference.points.at(-2)!],
        ];
        for (const [endpoint, inside] of ends) {
          const at = frame.toLocal(endpoint);
          const tangent = minus(frame.toLocal(inside), at);
          let best = 0.10;
          let connection: { hit: TrimPoint; only: 'start' | 'end' } | undefined;
          for (const segment of candidate.segments) {
            const along = tangent[0] * segment.vector[0] + tangent[1] * segment.vector[1];
            if (Math.abs(along) < 0.95 * Math.hypot(...tangent) * segment.size) continue;
            const offset = minus(at, segment.start);
            const t = (offset[0] * segment.vector[0] + offset[1] * segment.vector[1]) / segment.size ** 2;
            if (t < 0 || t > 1) continue;
            const distance = Math.hypot(offset[0] - t * segment.vector[0], offset[1] - t * segment.vector[1]);
            if (distance > best) continue;
            best = distance;
            connection = { hit: { index: segment.index, fraction: t, station: segment.station + t * segment.size, point: endpoint },
              only: along > 0 ? 'end' : 'start' };
          }
          if (connection) mark(id, connection.hit, candidate.length, connection.only);
        }
      }
      for (const a of junctionSegments) {
        for (const b of candidate.segments) {
          const det = cross(a.vector, b.vector);
          if (Math.abs(det) < 0.10 * a.size * b.size) continue;
          const offset = minus(b.start, a.start);
          const t = cross(offset, b.vector) / det;
          const u = cross(offset, a.vector) / det;
          const gap = Math.max(0, -t, t - 1) * a.size + Math.max(0, -u, u - 1) * b.size;
          if (gap > EPS) {
            if (reference.keepCurve || gap > MAX_JOIN_GAP_M || Math.abs(det) < 0.35 * a.size * b.size
              || input.length <= MAX_TAIL_M || candidate.length <= MAX_TAIL_M) continue;
            const firstStation = a.station + t * a.size;
            const secondStation = b.station + u * b.size;
            const firstEnd = t < 0 ? a.index === 0 : t > 1 ? a.index === reference.points.length - 2 : true;
            const secondEnd = u < 0 ? b.index === 0 : u > 1 ? b.index === line.points.length - 2 : true;
            if (!firstEnd || !secondEnd
              || Math.min(firstStation, input.length - firstStation) > MAX_TAIL_M
              || Math.min(secondStation, candidate.length - secondStation) > MAX_TAIL_M) continue;
            const point = frame.toLngLat(a.start[0] + t * a.vector[0], a.start[1] + t * a.vector[1]);
            nearJoins.push({ a: source.id, b: id, aLength: input.length, bLength: candidate.length, gap,
              first: { index: a.index, fraction: t, station: firstStation, point },
              second: { index: b.index, fraction: u, station: secondStation, point } });
            continue;
          }
          const sourceFraction = Math.max(0, Math.min(1, t));
          const targetFraction = Math.max(0, Math.min(1, u));
          const station = a.station + sourceFraction * a.size;
          if (!reference.keepCurve && Math.min(station, input.length - station) > SHIFT_JOIN_ZONE_M) continue;
          const point = frame.toLngLat(a.start[0] + sourceFraction * a.vector[0], a.start[1] + sourceFraction * a.vector[1]);
          if (input.length > MAX_FRAGMENT_M || candidate.length <= MAX_FRAGMENT_M) {
            mark(id, { index: b.index, fraction: targetFraction, station: b.station + targetFraction * b.size, point }, candidate.length);
          }
          if (!reference.keepCurve && (candidate.length > MAX_FRAGMENT_M || input.length <= MAX_FRAGMENT_M)) {
            mark(source.id, { index: a.index, fraction: sourceFraction, station, point }, input.length);
          }
        }
      }
    }
  }

  for (const { a, b, first, second, aLength, bLength } of nearJoins.sort((left, right) => left.gap - right.gap)) {
    const aEnd = first.station <= aLength / 2 ? 'start' : 'end';
    const bEnd = second.station <= bLength / 2 ? 'start' : 'end';
    if (trims.get(a)?.[aEnd] || trims.get(b)?.[bEnd] || trims.get(a)?.discard || trims.get(b)?.discard) continue;
    mark(a, first, aLength, aEnd);
    mark(b, second, bLength, bEnd);
  }

  let next = doc;
  for (const [id, { start, end, discard }] of trims) {
    if (discard) {
      next = removeLines(next, [id]);
      continue;
    }
    if (!start && !end) continue;
    if (start && end && end.station - start.station < 0.35) continue;
    const line = doc.lines[id];
    const first = start ? start.index + (start.fraction === 1 ? 2 : 1) : 0;
    const last = end ? end.index + Number(end.fraction !== 0) : line.points.length;
    const kept = [...(start ? [start.point] : []), ...line.points.slice(first, last), ...(end ? [end.point] : [])];
    if (kept.length >= 2) next = setLinePoints(next, id, kept);
  }
  return next;
}
