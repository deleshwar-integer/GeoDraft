import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import type { DrawMode } from './types';

const SAME_POINT_DEGREES = 1e-9;
const MAX_SMOOTH_POINTS = 400;
const MAX_SAMPLES_PER_SEGMENT = 12;
const ARC_STEP_RADIANS = (2 * Math.PI) / 180;
const MAX_ARC_POINTS = 360;
/** Below this sine of the angle between the chords, three points count as a straight line. */
const COLLINEAR_SINE = 1e-4;

/** Drop points that repeat the one before them, such as the extra click of a double-click. */
export function dedupe(points: readonly LngLat[]): LngLat[] {
  return points.filter((point, index) => index === 0
    || Math.abs(point[0] - points[index - 1][0]) > SAME_POINT_DEGREES
    || Math.abs(point[1] - points[index - 1][1]) > SAME_POINT_DEGREES);
}

function mix([ax, ay]: Point2, [bx, by]: Point2, from: number, to: number, t: number): Point2 {
  const wb = (t - from) / (to - from);
  return [ax * (1 - wb) + bx * wb, ay * (1 - wb) + by * wb];
}

/**
 * A centripetal Catmull-Rom curve through every point. It avoids the loops and overshoot that a
 * uniform spline makes when clicks are unevenly spaced. The input points stay vertices of the result.
 */
export function smoothCurve(points: readonly LngLat[], maxPoints = MAX_SMOOTH_POINTS): LngLat[] {
  const source = dedupe(points);
  if (source.length < 3) return source;
  const segments = source.length - 1;
  const samples = Math.min(MAX_SAMPLES_PER_SEGMENT, Math.floor((maxPoints - 1) / segments));
  if (samples < 2) return source;

  const frame = localFrame(source[0]);
  const local = source.map(frame.toLocal);
  const first = local[0], second = local[1], last = local[segments], beforeLast = local[segments - 1];
  const path: Point2[] = [
    [2 * first[0] - second[0], 2 * first[1] - second[1]],
    ...local,
    [2 * last[0] - beforeLast[0], 2 * last[1] - beforeLast[1]],
  ];

  const result: LngLat[] = [];
  for (let i = 0; i < segments; i++) {
    const [p0, p1, p2, p3] = path.slice(i, i + 4);
    const t0 = 0;
    const t1 = t0 + Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) ** 0.5;
    const t2 = t1 + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) ** 0.5;
    const t3 = t2 + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]) ** 0.5;
    result.push(source[i]);
    for (let step = 1; step < samples; step++) {
      const t = t1 + (t2 - t1) * step / samples;
      const a1 = mix(p0, p1, t0, t1, t);
      const a2 = mix(p1, p2, t1, t2, t);
      const a3 = mix(p2, p3, t2, t3, t);
      const b1 = mix(a1, a2, t0, t2, t);
      const b2 = mix(a2, a3, t1, t3, t);
      const [x, y] = mix(b1, b2, t1, t2, t);
      result.push(frame.toLngLat(x, y));
    }
  }
  result.push(source[segments]);
  return result;
}

/** The circular arc from `start` to `end` that passes through `via`. Collinear points stay a straight path. */
export function arcThrough(start: LngLat, via: LngLat, end: LngLat): LngLat[] {
  const frame = localFrame(start);
  const [vx, vy] = frame.toLocal(via);
  const [ex, ey] = frame.toLocal(end);
  // With the start at the origin, twice the signed area of start, via, end is 2 * cross(via, end).
  const cross = vx * ey - vy * ex;
  if (Math.abs(cross) < COLLINEAR_SINE * Math.hypot(vx, vy) * Math.hypot(ex, ey)) return [start, via, end];

  const viaSquared = vx * vx + vy * vy;
  const endSquared = ex * ex + ey * ey;
  const cx = (ey * viaSquared - vy * endSquared) / (2 * cross);
  const cy = (vx * endSquared - ex * viaSquared) / (2 * cross);
  const radius = Math.hypot(cx, cy);
  const from = Math.atan2(-cy, -cx);
  const to = Math.atan2(ey - cy, ex - cx);
  // The sign of the cross product tells whether start, via, end run counter-clockwise.
  const sweep = cross > 0
    ? ((to - from) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI)
    : -(((from - to) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI));

  const steps = Math.min(MAX_ARC_POINTS, Math.max(8, Math.ceil(Math.abs(sweep) / ARC_STEP_RADIANS)));
  const arc: LngLat[] = [start];
  for (let i = 1; i < steps; i++) {
    const angle = from + sweep * i / steps;
    arc.push(frame.toLngLat(cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)));
  }
  arc.push(end);
  return arc;
}

export interface RadiusCurve {
  radius: string;
  side: 1 | -1;
}

export function minimumCurveRadius([start, end]: readonly LngLat[]) {
  if (!start || !end) return 0;
  return Math.hypot(...localFrame(start).toLocal(end)) / 2;
}

export function radiusCurve(start: LngLat, end: LngLat, options: RadiusCurve): LngLat[] {
  const frame = localFrame(start);
  const [x, y] = frame.toLocal(end);
  const halfChord = Math.hypot(x, y) / 2;
  const radius = options.radius.trim() === '' ? halfChord : Number(options.radius);
  if (!halfChord || !Number.isFinite(radius) || radius < halfChord) return [];
  const sagitta = halfChord * (halfChord / radius) / (1 + Math.sqrt(1 - (halfChord / radius) ** 2));
  const scale = options.side * sagitta / (2 * halfChord);
  const via = frame.toLngLat(x / 2 - y * scale, y / 2 + x * scale);
  return arcThrough(start, via, end);
}

/** Turn the points an engineer clicked into the path to store, for the chosen drawing mode. */
export function sketchPath(points: readonly LngLat[], mode: DrawMode, options: RadiusCurve = { radius: '', side: 1 }): LngLat[] {
  const clicks = dedupe(points);
  if (mode === 'radius' && clicks.length === 2) return radiusCurve(clicks[0], clicks[1], options);
  if (mode === 'smooth') return smoothCurve(clicks);
  if (mode === 'arc' && clicks.length === 3) return arcThrough(clicks[0], clicks[1], clicks[2]);
  return clicks;
}
