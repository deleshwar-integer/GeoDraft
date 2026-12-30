import {
  arc, circleCircle, closestParam, crossings, elementLength, line, lineCircle, node, pointAt, SAME_POINT_M, startAngle, subElement,
  tangentAt, type ArcElement, type Element,
} from '../geometry/element';
import type { Path } from '../geometry/path';
import { add, angleOf, cross, dist, dot, mul, perp, polar, positive, sub, TAU, type Vec } from '../geometry/vec';
import { fail, ok, type Result } from './result';

/** Directions must agree to within a hundredth of a degree for a join to count as tangent. */
export const TANGENT_TOLERANCE = 0.01 * Math.PI / 180;

/** An element, where it was picked, and which of its ends may be extended. */
export interface FilletSide {
  el: Element;
  pick: Vec;
  canExtendStart: boolean;
  canExtendEnd: boolean;
}

/** Where an element now ends, and which part of it stays. */
export interface Cut { at: number; keep: 'start' | 'end' }
export interface FilletSolution {
  arc: ArcElement | null;
  first: Cut;
  second: Cut;
}

/** Direction of travel, also beyond the ends. */
const directionAt = (el: Element, t: number): Vec => el.kind === 'line' ? tangentAt(el, 0)
  : mul(perp(polar(startAngle(el) + el.sweep * t)), Math.sign(el.sweep) || 1);

type Support = { kind: 'line'; a: Vec; b: Vec } | { kind: 'circle'; c: Vec; r: number };

/** Every position `r` away from an element, taking it as an endless line or a full circle. */
function around(el: Element, r: number): Support[] {
  if (el.kind === 'line') {
    const side = mul(perp(tangentAt(el, 0)), r);
    return [side, mul(side, -1)].map(shift => ({ kind: 'line', a: add(el.a.p, shift), b: add(el.b.p, shift) }));
  }
  return [el.r + r, Math.abs(el.r - r)].filter(size => size > SAME_POINT_M).map(size => ({ kind: 'circle', c: el.c, r: size }));
}

function supportsMeet(u: Support, v: Support): Vec[] {
  if (u.kind === 'circle') return v.kind === 'circle' ? circleCircle(u, v) : lineCircle(v.a, v.b, u);
  if (v.kind === 'circle') return lineCircle(u.a, u.b, v);
  return crossings(line(node(u.a), node(u.b)), line(node(v.a), node(v.b)), true, true).map(hit => hit.p);
}

/** The part of an element that stays when it now ends at `t`, judged by where it was picked. */
function cutFor({ el, pick, canExtendStart, canExtendEnd }: FilletSide, t: number): Cut | null {
  const slack = SAME_POINT_M / Math.max(elementLength(el), SAME_POINT_M);
  if (t > 1 + slack && !canExtendEnd) return null;
  if (t < -slack && !canExtendStart) return null;
  const at = Math.abs(t) <= slack ? 0 : Math.abs(t - 1) <= slack ? 1 : t;
  const keep = at >= 1 ? 'start' : at <= 0 ? 'end' : closestParam(el, pick) <= at ? 'start' : 'end';
  return { at, keep };
}

/** Direction at the cut, going from the part that stays towards the corner. */
const towardsCorner = (el: Element, cut: Cut): Vec => mul(directionAt(el, cut.at), cut.keep === 'start' ? 1 : -1);

/**
 * The arc of a given radius that meets both elements smoothly. Works for any mix of straight lines and arcs. When
 * several arcs fit, the one nearest to the two picks wins. Radius zero gives a sharp corner.
 */
export function solveFillet(a: FilletSide, b: FilletSide, radius: number): Result<FilletSolution> {
  if (!Number.isFinite(radius) || radius < 0) return fail('The radius must be zero or more.');
  const found: (FilletSolution & { cost: number })[] = [];
  const offer = (round: ArcElement | null, first: Cut, second: Cut) => found.push({
    arc: round, first, second, cost: dist(pointAt(a.el, first.at), a.pick) + dist(pointAt(b.el, second.at), b.pick),
  });
  if (radius < SAME_POINT_M) {
    for (const hit of crossings(a.el, b.el, true, true)) {
      const first = cutFor(a, hit.ta), second = cutFor(b, hit.tb);
      if (first && second) offer(null, first, second);
    }
  } else {
    for (const c of around(a.el, radius).flatMap(u => around(b.el, radius).flatMap(v => supportsMeet(u, v)))) {
      const first = cutFor(a, closestParam(a.el, c, true)), second = cutFor(b, closestParam(b.el, c, true));
      if (!first || !second) continue;
      const from = pointAt(a.el, first.at), to = pointAt(b.el, second.at);
      const leaving = towardsCorner(a.el, first), arriving = mul(towardsCorner(b.el, second), -1);
      const turn = cross(leaving, sub(c, from)) > 0 ? 1 : -1;
      const sweep = positive((angleOf(sub(to, c)) - angleOf(sub(from, c))) * turn);
      if (sweep < 1e-7 || sweep > TAU - 1e-7) continue;
      const round = { ...arc(node(from), node(to), c, sweep * turn), r: radius };
      if (dot(tangentAt(round, 0), leaving) < Math.cos(TANGENT_TOLERANCE) || dot(tangentAt(round, 1), arriving) < Math.cos(TANGENT_TOLERANCE)) continue;
      offer(round, first, second);
    }
  }
  if (found.length) return ok(found.reduce((best, next) => next.cost < best.cost - 1e-9 ? next : best));
  return fail(radius < SAME_POINT_M ? 'These two lines do not meet, so they have no corner.' : 'This radius does not fit between these two lines.');
}

/** The largest radius that still fits, found by halving. Zero when none does. */
export function largestRadius(a: FilletSide, b: FilletSide): number {
  if (!solveFillet(a, b, 0.01).ok) return 0;
  let low = 0.01, high = (elementLength(a.el) + elementLength(b.el)) * 10;
  while (high - low > 1e-4) {
    const middle = (low + high) / 2;
    if (solveFillet(a, b, middle).ok) low = middle; else high = middle;
  }
  return low;
}

/** Cut or extend one element of a path and drop everything on the corner side of it. */
export function applyCut(path: Path, index: number, cut: Cut): Path {
  const el = path.els[index];
  return { closed: false, els: cut.keep === 'start'
    ? [...path.els.slice(0, index), subElement(el, 0, cut.at)] : [subElement(el, cut.at, 1), ...path.els.slice(index + 1)] };
}

/** How much of a path a cut takes away, in metres. */
export function removedLength(path: Path, index: number, { at, keep }: Cut): number {
  const rest = keep === 'start' ? path.els.slice(index + 1) : path.els.slice(0, index);
  return rest.reduce((total, el) => total + elementLength(el), Math.max(0, keep === 'start' ? 1 - at : at) * elementLength(path.els[index]));
}

/** How a picked piece of a path may be filleted. Only the outermost pieces of an open path can be extended. */
export const filletSide = (path: Path, index: number, pick: Vec): FilletSide => ({
  el: path.els[index], pick, canExtendStart: !path.closed && index === 0, canExtendEnd: !path.closed && index === path.els.length - 1,
});

/** The two pieces that meet at the end of element `index`, limited to what each piece can give up. */
export function cornerSides(path: Path, index: number): Result<[FilletSide, FilletSide]> {
  const next = (index + 1) % path.els.length;
  if (next === 0 && !path.closed) return fail('That vertex is the end of the line, so it has no corner.');
  const before = path.els[index], after = path.els[next];
  return ok([{ el: before, pick: before.a.p, canExtendStart: false, canExtendEnd: false },
    { el: after, pick: after.b.p, canExtendStart: false, canExtendEnd: false }]);
}

/** True when the path turns at the end of element `index`. */
export function isCorner(path: Path, index: number): boolean {
  const next = path.els[index + 1] ?? (path.closed ? path.els[0] : undefined);
  return !!next && dot(tangentAt(path.els[index], 1), tangentAt(next, 0)) < Math.cos(TANGENT_TOLERANCE);
}

/** Put a new piece between the shortened elements `index` and `index + 1`. */
function replaceCorner(path: Path, index: number, left: Element, middle: Element, right: Element): Path {
  const next = (index + 1) % path.els.length;
  const els = next === 0 ? [right, ...path.els.slice(1, -1), left, middle]
    : [...path.els.slice(0, index), left, middle, right, ...path.els.slice(next + 1)];
  return { ...path, els };
}

/** Round the corner where element `index` meets the next one. Only those two pieces change. */
export function filletCorner(path: Path, index: number, radius: number): Result<Path> {
  const sides = cornerSides(path, index);
  if (!sides.ok) return sides;
  if (!isCorner(path, index)) return fail('The line is already smooth here.');
  const [a, b] = sides.value, solved = solveFillet(a, b, radius);
  if (!solved.ok) return solved;
  const { arc: round, first, second } = solved.value;
  if (!round) return ok(path);
  if (first.keep !== 'start' || second.keep !== 'end' || first.at === 0 || second.at === 1) return fail('This radius does not fit this corner.');
  const left = subElement(a.el, 0, first.at), right = subElement(b.el, second.at, 1);
  return ok(replaceCorner(path, index, left, { ...round, a: left.b, b: right.a }, right));
}

/** Round every corner that can take the radius. */
export function filletAll(path: Path, radius: number): { path: Path; rounded: number; skipped: number } {
  let next = path, rounded = 0, skipped = 0;
  // From the last corner back, so the positions of the corners still to do never shift.
  for (let i = path.els.length - 1; i >= 0; i--) {
    if (!isCorner(next, i)) continue;
    const result = filletCorner(next, i, radius);
    if (!result.ok) { skipped++; continue; }
    rounded++;
    next = result.value;
  }
  return { path: next, rounded, skipped };
}

/** Straight bevel between two separate elements: `d1` and `d2` back from where they meet. */
export function solveChamfer(a: FilletSide, b: FilletSide, d1: number, d2: number): Result<{ bevel: [Vec, Vec]; first: Cut; second: Cut }> {
  if (!(d1 >= 0) || !(d2 >= 0) || d1 + d2 === 0) return fail('At least one chamfer distance must be more than zero.');
  if (a.el.kind !== 'line' || b.el.kind !== 'line') return fail('Chamfer works on straight pieces. Use FILLET for arcs.');
  const corner = solveFillet(a, b, 0);
  if (!corner.ok) return corner;
  const back = ({ el }: FilletSide, { at, keep }: Cut, d: number): Cut => ({ keep, at: at + (keep === 'start' ? -d : d) / elementLength(el) });
  const first = back(a, corner.value.first, d1), second = back(b, corner.value.second, d2);
  if ([first, second].some(({ at, keep }) => keep === 'start' ? at <= 0 : at >= 1)) return fail('The chamfer distance is longer than the line.');
  return ok({ bevel: [pointAt(a.el, first.at), pointAt(b.el, second.at)], first, second });
}

export function chamferCorner(path: Path, index: number, d1: number, d2: number): Result<Path> {
  const sides = cornerSides(path, index);
  if (!sides.ok) return sides;
  if (!isCorner(path, index)) return fail('The line is straight here.');
  const [a, b] = sides.value, solved = solveChamfer(a, b, d1, d2);
  if (!solved.ok) return solved;
  const left = subElement(a.el, 0, solved.value.first.at), right = subElement(b.el, solved.value.second.at, 1);
  return ok(replaceCorner(path, index, left, line(left.b, right.a), right));
}
