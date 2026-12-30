import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { arcThrough } from './curves';

/** The points a shaped curve runs through: its two ends and the three handles between them. */
export const SHAPE_CONTROLS = 5;
const CLOSEST_M = 0.05;
const LARGEST_TURN = 100 * Math.PI / 180;
const LEG_TANGENT_RADIANS = 3 * Math.PI / 180;

const sub = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];
const angleOf = (a: Point2, b: Point2) => Math.atan2(b[1] - a[1], b[0] - a[0]);
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Directions of travel at three points of the circle through them. */
function circleDirections(a: Point2, b: Point2, c: Point2): [number, number, number] {
  const ab = angleOf(a, b), bc = angleOf(b, c), ac = angleOf(a, c);
  return [ab - wrap(bc - ac), ab + wrap(bc - ac), bc + wrap(ac - ab)];
}

/** The arc that leaves `a` in the direction `leaving` and ends in `b`. Null when it would turn back on itself. */
function arcFrom(a: Point2, leaving: number, b: Point2, frame: ReturnType<typeof localFrame>, ends: [LngLat, LngLat]): LngLat[] | null {
  const half = wrap(angleOf(a, b) - leaving);
  if (Math.abs(half) > Math.PI / 2) return null;
  const [dx, dy] = sub(b, a), bulge = Math.tan(half / 2) / 2;
  return arcThrough(ends[0], frame.toLngLat((a[0] + b[0]) / 2 + dy * bulge, (a[1] + b[1]) / 2 - dx * bulge), ends[1]);
}

/** Two arcs that join `a` to `b` without a kink, with the given directions at both ends. */
function joinWithArcs(a: Point2, from: number, b: Point2, to: number, frame: ReturnType<typeof localFrame>, ends: [LngLat, LngLat]) {
  const v = sub(b, a), t1: Point2 = [Math.cos(from), Math.sin(from)], t2: Point2 = [Math.cos(to), Math.sin(to)];
  const vv = v[0] ** 2 + v[1] ** 2, vt = v[0] * (t1[0] + t2[0]) + v[1] * (t1[1] + t2[1]);
  // The arcs meet where both have the same tangent length.
  const d = vv / (vt + Math.sqrt(vt ** 2 + 2 * Math.max(0, 1 - t1[0] * t2[0] - t1[1] * t2[1]) * vv));
  if (!Number.isFinite(d) || d <= 0) return null;
  const middle: Point2 = [(a[0] + b[0] + d * (t1[0] - t2[0])) / 2, (a[1] + b[1] + d * (t1[1] - t2[1])) / 2];
  const joint = frame.toLngLat(...middle);
  const first = arcFrom(a, from, middle, frame, [ends[0], joint]);
  const back = arcFrom(b, to + Math.PI, middle, frame, [ends[1], joint]);
  return first && back && [first, back.reverse()];
}

/**
 * True arcs through the five controls that meet without a kink. `legs` are points on the straight edges beyond the
 * ends. An end that `held` already ran on straight into its edge keeps doing so.
 */
export function shapedArcs(controls: readonly LngLat[], legs: { before?: LngLat; after?: LngLat } = {}, held?: readonly LngLat[]): LngLat[][] | null {
  if (controls.length !== SHAPE_CONTROLS || controls.some(p => !p.every(Number.isFinite))) return null;
  const frame = localFrame(controls[0]), xy = controls.map(frame.toLocal);
  if (xy.some((p, i) => i && Math.hypot(...sub(p, xy[i - 1])) < CLOSEST_M)) return null;
  // A handle dragged past its neighbour would fold the curve back.
  if (xy.some((p, i) => i > 1 && Math.abs(wrap(angleOf(xy[i - 1], p) - angleOf(xy[i - 2], xy[i - 1]))) > LARGEST_TURN)) return null;
  const directions = xy.map((_, i) => i === 0 ? circleDirections(xy[0], xy[1], xy[2])[0]
    : i === xy.length - 1 ? circleDirections(xy[i - 2], xy[i - 1], xy[i])[2] : circleDirections(xy[i - 1], xy[i], xy[i + 1])[1]);
  if (held) {
    const [start, end] = endDirections(held);
    const incoming = legs.before && angleOf(frame.toLocal(legs.before), frame.toLocal(held[0]));
    const outgoing = legs.after && angleOf(frame.toLocal(held.at(-1)!), frame.toLocal(legs.after));
    if (incoming !== undefined && Math.abs(wrap(start - incoming)) < LEG_TANGENT_RADIANS) directions[0] = incoming;
    if (outgoing !== undefined && Math.abs(wrap(end - outgoing)) < LEG_TANGENT_RADIANS) directions[xy.length - 1] = outgoing;
  }
  const arcs: LngLat[][] = [];
  for (let i = 1; i < xy.length; i++) {
    const pair = joinWithArcs(xy[i - 1], directions[i - 1], xy[i], directions[i], frame, [controls[i - 1], controls[i]]);
    if (!pair) return null;
    arcs.push(...pair);
  }
  return arcs;
}

/** Directions of travel at both ends of a sampled curve, read from the arcs of its first and last samples. */
function endDirections(points: readonly LngLat[]): [number, number] {
  const frame = localFrame(points[0]), xy = points.map(frame.toLocal);
  return [circleDirections(xy[0], xy[1], xy[2])[0], circleDirections(xy.at(-3)!, xy.at(-2)!, xy.at(-1)!)[2]];
}

/** The controls an unshaped arc starts with: its ends, middle and quarter points, all of them samples of the arc. */
export const controlsOf = (points: readonly LngLat[]): LngLat[] =>
  Array.from({ length: SHAPE_CONTROLS }, (_, i) => points[Math.floor(i * points.length / (SHAPE_CONTROLS - 1))] ?? points.at(-1)!);
