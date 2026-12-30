import type { LngLat } from '../../../../shared/types/geo';
import { add, angleOf, cross, dist, dot, len, lerp, mul, perp, polar, positive, signed, sub, TAU, type Vec } from './vec';

/** Closer than this, two positions are the same point. A tenth of a millimetre. */
export const SAME_POINT_M = 1e-4;

/**
 * A vertex. `ll` is the exact stored coordinate and is kept for as long as the vertex does not move, so an edit never
 * changes a vertex it did not touch, not even by rounding.
 */
export interface Node {
  p: Vec;
  ll?: LngLat;
}

export interface LineElement { kind: 'line'; a: Node; b: Node }
export interface ArcElement {
  kind: 'arc';
  a: Node;
  b: Node;
  c: Vec;
  r: number;
  /** Signed turn from `a` to `b` in radians. Positive is counter-clockwise. */
  sweep: number;
  /** The stored samples of an arc that has not changed. */
  samples?: LngLat[];
}
/** One straight or circular piece of a line. Consecutive elements share their end vertex. */
export type Element = LineElement | ArcElement;

export const line = (a: Node, b: Node): LineElement => ({ kind: 'line', a, b });
export const node = (p: Vec, ll?: LngLat): Node => ({ p, ll });

export function arc(a: Node, b: Node, c: Vec, sweep: number): ArcElement {
  return { kind: 'arc', a, b, c, r: dist(a.p, c), sweep };
}

/** The circle through three points, or null when they are in line. */
export function circleThrough(a: Vec, b: Vec, c: Vec): { c: Vec; r: number } | null {
  const u = sub(b, a), v = sub(c, a), d = 2 * cross(u, v);
  if (Math.abs(d) <= 2e-9 * len(u) * len(v) || len(u) < 1e-9 || len(v) < 1e-9) return null;
  const uu = dot(u, u), vv = dot(v, v);
  const offset: Vec = [(v[1] * uu - u[1] * vv) / d, (u[0] * vv - v[0] * uu) / d];
  return { c: add(a, offset), r: len(offset) };
}

/** The arc from `a` to `b` that passes through `via`. A straight line when the three are in line. */
export function arcThrough(a: Node, via: Vec, b: Node): Element {
  const circle = circleThrough(a.p, via, b.p);
  if (!circle) return line(a, b);
  const full = positive(angleOf(sub(b.p, circle.c)) - angleOf(sub(a.p, circle.c)));
  const at = positive(angleOf(sub(via, circle.c)) - angleOf(sub(a.p, circle.c)));
  return arc(a, b, circle.c, at <= full ? full : full - TAU);
}

export const startAngle = (el: ArcElement) => angleOf(sub(el.a.p, el.c));
export const elementLength = (el: Element) => el.kind === 'line' ? dist(el.a.p, el.b.p) : el.r * Math.abs(el.sweep);

/** The position a fraction of the way along, 0 to 1. Values outside continue the line or circle. */
export function pointAt(el: Element, t: number): Vec {
  if (t === 0) return el.a.p;
  if (t === 1) return el.b.p;
  return el.kind === 'line' ? lerp(el.a.p, el.b.p, t) : add(el.c, polar(startAngle(el) + el.sweep * t, el.r));
}

/** Unit direction of travel a fraction of the way along. */
export function tangentAt(el: Element, t: number): Vec {
  if (el.kind === 'line') {
    const d = sub(el.b.p, el.a.p), size = len(d) || 1;
    return [d[0] / size, d[1] / size];
  }
  return mul(perp(polar(startAngle(el) + el.sweep * t)), Math.sign(el.sweep) || 1);
}

/** The parameter of the closest position. With `extend` the element continues past both ends. */
export function closestParam(el: Element, p: Vec, extend = false): number {
  let t: number;
  if (el.kind === 'line') {
    const d = sub(el.b.p, el.a.p), size = dot(d, d);
    t = size ? dot(sub(p, el.a.p), d) / size : 0;
  } else {
    // Measure the turn either side of the middle, so positions beyond the ends go to the nearer end.
    const middle = startAngle(el) + el.sweep / 2;
    t = 0.5 + signed(angleOf(sub(p, el.c)) - middle) / el.sweep;
  }
  return extend ? t : Math.max(0, Math.min(1, t));
}

export const reversed = (el: Element): Element => el.kind === 'line' ? { ...el, a: el.b, b: el.a }
  : { ...el, a: el.b, b: el.a, sweep: -el.sweep, samples: el.samples && [...el.samples].reverse() };

/** The part between two parameters. Ends that are not cut keep their exact vertex. */
export function subElement(el: Element, from: number, to: number): Element {
  if (from === 0 && to === 1) return el;
  const a = from === 0 ? el.a : from === 1 ? el.b : node(pointAt(el, from));
  const b = to === 1 ? el.b : to === 0 ? el.a : node(pointAt(el, to));
  return el.kind === 'line' ? line(a, b) : { kind: 'arc', a, b, c: el.c, r: el.r, sweep: el.sweep * (to - from) };
}

export interface Box { minX: number; minY: number; maxX: number; maxY: number }

export function elementBox(el: Element): Box {
  const points = [el.a.p, el.b.p];
  if (el.kind === 'arc') {
    for (let quarter = 0; quarter < 4; quarter++) {
      const t = quadrantParam(el, quarter);
      if (t !== null) points.push(pointAt(el, t));
    }
  }
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** Where an arc passes 0°, 90°, 180° or 270° of its circle, or null when it does not. */
export function quadrantParam(el: ArcElement, quarter: number): number | null {
  const turn = quarter * Math.PI / 2 - startAngle(el), around = el.sweep > 0 ? positive(turn) : positive(-turn);
  // An arc that starts exactly on a quarter can come out as almost a full turn.
  const t = (around > TAU - 1e-9 ? 0 : around) / Math.abs(el.sweep);
  return t <= 1 + 1e-9 ? Math.min(1, t) : null;
}

export const boxesTouch = (a: Box, b: Box, gap = 0) =>
  a.minX <= b.maxX + gap && b.minX <= a.maxX + gap && a.minY <= b.maxY + gap && b.minY <= a.maxY + gap;

export interface Crossing { p: Vec; ta: number; tb: number }

const onElement = (t: number, el: Element, slack: number) => {
  const tolerance = slack / Math.max(elementLength(el), 1e-9);
  return t >= -tolerance && t <= 1 + tolerance;
};

interface Circle { c: Vec; r: number }

/** Where two whole lines or circles meet. Straight elements count as endless, arcs as full circles. */
function supportCrossings(a: Element, b: Element): Vec[] {
  if (a.kind === 'line' && b.kind === 'line') {
    const u = sub(a.b.p, a.a.p), v = sub(b.b.p, b.a.p), d = cross(u, v);
    if (Math.abs(d) <= 1e-9 * len(u) * len(v)) return [];
    return [add(a.a.p, mul(u, cross(sub(b.a.p, a.a.p), v) / d))];
  }
  if (a.kind === 'arc' && b.kind === 'arc') return circleCircle(a, b);
  return a.kind === 'line' ? lineCircle(a.a.p, a.b.p, b as ArcElement) : lineCircle(b.a.p, b.b.p, a as ArcElement);
}

export function lineCircle(a: Vec, b: Vec, { c, r }: Circle): Vec[] {
  const d = sub(b, a), size = len(d);
  if (size < 1e-12) return [];
  const u = mul(d, 1 / size), along = dot(sub(c, a), u), foot = add(a, mul(u, along));
  const gap = dist(foot, c);
  if (gap > r + 1e-7) return [];
  const half = Math.sqrt(Math.max(0, r * r - gap * gap));
  return half < 1e-6 ? [foot] : [add(foot, mul(u, -half)), add(foot, mul(u, half))];
}

export function circleCircle(a: Circle, b: Circle): Vec[] {
  const d = dist(a.c, b.c);
  if (d < 1e-9 || d > a.r + b.r + 1e-7 || d < Math.abs(a.r - b.r) - 1e-7) return [];
  const along = (a.r ** 2 - b.r ** 2 + d * d) / (2 * d);
  const u = mul(sub(b.c, a.c), 1 / d), foot = add(a.c, mul(u, along));
  const half = Math.sqrt(Math.max(0, a.r ** 2 - along ** 2));
  return half < 1e-6 ? [foot] : [add(foot, mul(perp(u), half)), add(foot, mul(perp(u), -half))];
}

/**
 * Where two elements meet. `extendA` and `extendB` let an element continue past its ends, as Extend and
 * apparent-intersection snaps need.
 */
export function crossings(a: Element, b: Element, extendA = false, extendB = false, slack = 1e-6): Crossing[] {
  return supportCrossings(a, b).map(p => ({ p, ta: closestParam(a, p, true), tb: closestParam(b, p, true) }))
    .filter(hit => (extendA || onElement(hit.ta, a, slack)) && (extendB || onElement(hit.tb, b, slack)));
}
