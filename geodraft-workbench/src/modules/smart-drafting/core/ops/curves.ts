import { arcThrough, circleThrough, closestParam, line, node, pointAt, tangentAt, type Element, type Node } from '../geometry/element';
import { pathNodes, type Path } from '../geometry/path';
import { add, dist, dot, len, lerp, mul, perp, sub, unit, type Vec } from '../geometry/vec';
import { fail, ok, type Result } from './result';

const gapTo = (el: Element, p: Vec) => dist(pointAt(el, closestParam(el, p)), p);

export interface ArcFit {
  el: Element;
  /** Distances of the fitted positions from the arc, in metres. */
  rms: number;
  worst: number;
}

/**
 * The arc from the first position to the last that lies closest to the ones between. Both ends stay where they are, so
 * the only unknown is how far the arc bulges. The fit is least squares, not a guess from one point.
 */
export function fitArc(nodes: readonly Node[]): ArcFit {
  const a = nodes[0], b = nodes[nodes.length - 1], inner = nodes.slice(1, -1).map(n => n.p);
  const chord = sub(b.p, a.p), middle = lerp(a.p, b.p, 0.5), side = unit(perp(chord)) ?? [0, 1];
  const bulging = (h: number): Element => Math.abs(h) < 1e-6 ? line(a, b) : arcThrough(a, add(middle, mul(side, h)), b);
  const misses = (h: number) => inner.map(p => {
    const el = bulging(h);
    if (el.kind === 'line') return dot(sub(p, a.p), side);
    // Signed, so the fit can tell which way to move.
    return (dist(p, el.c) - el.r) * -Math.sign(el.sweep) ;
  });
  // Each position with the two ends makes a circle. Start from the middle value of their bulges.
  const bulges = inner.map(p => {
    const circle = circleThrough(a.p, p, b.p);
    if (!circle) return 0;
    const toCentre = dot(sub(circle.c, middle), side), height = dot(sub(p, middle), side);
    return toCentre + Math.sign(height || 1) * circle.r;
  }).sort((x, y) => x - y);
  let h = bulges.length ? bulges[bulges.length >> 1] : 0;
  const cost = (value: number) => misses(value).reduce((total, miss) => total + miss * miss, 0);
  let step = Math.max(Math.abs(h) / 4, len(chord) / 1000);
  for (let i = 0; i < 80 && step > 1e-7; i++) {
    const here = cost(h), up = cost(h + step), down = cost(h - step);
    if (up < here && up <= down) h += step;
    else if (down < here) h -= step;
    else step /= 2;
  }
  const el = bulging(h), gaps = inner.map(p => gapTo(el, p));
  return { el, worst: Math.max(0, ...gaps), rms: Math.sqrt(gaps.reduce((total, gap) => total + gap * gap, 0) / Math.max(1, gaps.length)) };
}

export interface CurveFit {
  path: Path;
  arcs: number;
  rms: number;
  worst: number;
  /** Sharpest turn left where two fitted pieces meet, in radians. */
  sharpestJoint: number;
}

const MAX_FITTED_PIECES = 6;

/**
 * Replace the vertices between two others with as few arcs as follow them within `tolerance` metres. Nothing outside
 * the range changes. Refuses when the vertices do not describe a curve that simple.
 */
export function fitCurve(path: Path, from: number, to: number, tolerance: number): Result<CurveFit> {
  const nodes = pathNodes(path);
  if (path.closed || from < 0 || to >= nodes.length || to - from < 2) return fail('Pick two vertices of an open line with at least one vertex between them.');
  const pieces: ArcFit[] = [];
  for (let start = from; start < to;) {
    if (pieces.length === MAX_FITTED_PIECES) {
      return fail('These vertices do not follow a simple curve within the tolerance. Raise the tolerance or correct them by hand.');
    }
    // Reach as far as one arc can follow the vertices.
    let end = start + 1, best: ArcFit = { el: line(nodes[start], nodes[end]), rms: 0, worst: 0 };
    for (let next = to; next > start + 1; next--) {
      const fit = fitArc(nodes.slice(start, next + 1));
      if (fit.worst <= tolerance) { best = fit; end = next; break; }
    }
    pieces.push(best);
    start = end;
  }
  const fitted = pieces.map(piece => piece.el);
  const els = [...path.els.slice(0, from), ...fitted, ...path.els.slice(to)];
  let sharpestJoint = 0;
  for (let i = Math.max(1, from); i <= from + fitted.length && i < els.length; i++) {
    sharpestJoint = Math.max(sharpestJoint, Math.acos(Math.max(-1, Math.min(1, dot(tangentAt(els[i - 1], 1), tangentAt(els[i], 0))))));
  }
  return ok({
    path: { closed: false, els }, arcs: fitted.filter(el => el.kind === 'arc').length, sharpestJoint,
    worst: Math.max(...pieces.map(piece => piece.worst)), rms: Math.max(...pieces.map(piece => piece.rms)),
  });
}

/** Vertices to keep so that no removed one was further than `tolerance` from the simpler line. */
export function simplifyPath(path: Path, tolerance: number, keep: ReadonlySet<number> = new Set()): { path: Path; removed: number } {
  const nodes = pathNodes(path), count = nodes.length;
  const kept = new Set<number>([0, count - 1, ...keep]);
  // Arcs are already as simple as they can be, so their ends stay.
  path.els.forEach((el, i) => { if (el.kind === 'arc') { kept.add(i); kept.add((i + 1) % count); } });
  const fixed = [...kept].sort((a, b) => a - b);
  const reduce = (from: number, to: number) => {
    if (to - from < 2) return;
    const chord = line(nodes[from], nodes[to]);
    let worst = 0, at = -1;
    for (let i = from + 1; i < to; i++) {
      const gap = gapTo(chord, nodes[i].p);
      if (gap > worst) { worst = gap; at = i; }
    }
    if (worst <= tolerance) return;
    kept.add(at);
    reduce(from, at);
    reduce(at, to);
  };
  for (let i = 1; i < fixed.length; i++) reduce(fixed[i - 1], fixed[i]);
  const order = [...kept].sort((a, b) => a - b);
  if (order.length === count) return { path, removed: 0 };
  const els = order.slice(1).map((to, i): Element => to - order[i] === 1 ? path.els[order[i]] : line(nodes[order[i]], nodes[to]));
  if (path.closed) els.push(path.els[count - 1]);
  return { path: { ...path, els }, removed: count - order.length };
}

/** Turns up to this sharp are treated as part of a curve. Sharper ones are real corners and stay. */
const MAX_CURVE_TURN = 40 * Math.PI / 180;

/**
 * Add vertices where a curve is drawn with too few. Every existing vertex stays exactly where it is. New ones lie on
 * the average of the two circles through neighbouring vertices, so a true arc comes back as the same arc.
 */
export function densifyCurve(path: Path, from: number, to: number, tolerance: number): { path: Path; added: number } {
  const els: Element[] = [];
  let added = 0;
  const turnAt = (i: number) => {
    const before = path.els[i - 1], after = path.els[i];
    return before?.kind === 'line' && after?.kind === 'line'
      ? Math.acos(Math.max(-1, Math.min(1, dot(tangentAt(before, 1), tangentAt(after, 0))))) : 0;
  };
  const curved = (i: number) => { const turn = turnAt(i); return turn > 1e-4 && turn < MAX_CURVE_TURN; };
  path.els.forEach((el, i) => {
    const guides: Element[] = [];
    if (el.kind === 'line' && i >= from && i < to) {
      if (curved(i)) guides.push(arcThrough(path.els[i - 1].a, el.a.p, el.b));
      if (curved(i + 1)) guides.push(arcThrough(el.a, el.b.p, path.els[i + 1].b));
    }
    const arcs = guides.filter(guide => guide.kind === 'arc');
    const size = dist(el.a.p, el.b.p);
    const bulge = arcs.length ? Math.max(...arcs.map(({ r }) => r - Math.sqrt(Math.max(0, r * r - size * size / 4)))) : 0;
    const steps = Math.min(64, Math.ceil(Math.sqrt(bulge / tolerance)));
    if (steps < 2) { els.push(el); return; }
    let previous = el.a;
    for (let k = 1; k <= steps; k++) {
      const t = k / steps, chord = lerp(el.a.p, el.b.p, t);
      const offset = arcs.map(guide => sub(pointAt(guide, closestParam(guide, chord)), chord));
      const share = arcs.length === 2 ? add(mul(offset[0], 1 - t), mul(offset[1], t)) : offset[0];
      const next = k === steps ? el.b : node(add(chord, share));
      els.push(line(previous, next));
      previous = next;
    }
    added += steps - 1;
  });
  return { path: added ? { ...path, els } : path, added };
}

/** Straight pieces in place of arcs, through the arcs' ends only. */
export const straighten = (path: Path): Path => ({ ...path, els: path.els.map(el => el.kind === 'arc' ? line(el.a, el.b) : el) });
