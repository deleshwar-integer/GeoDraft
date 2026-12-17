import type { LngLat } from '../../../../shared/types/geo';
import type { WorkFrame } from '../geo/work-frame';
import {
  arcThrough, closestParam, crossings, elementBox, elementLength, boxesTouch, line, node, pointAt, reversed,
  SAME_POINT_M, subElement, tangentAt, type ArcElement, type Element, type Node,
} from './element';
import { add, cross, dist, dot, mul, sub, TAU, type Vec } from './vec';

/** A line as a run of elements. `closed` means the last element ends where the first begins. */
export interface Path {
  els: Element[];
  closed: boolean;
}

/** Build a path from pieces that follow each other. Pieces that meet share one vertex object, as every path must. */
export function pathOf(els: readonly Element[], closed = false): Path {
  const linked: Element[] = [];
  els.forEach((el, i) => linked.push(i && el.a !== linked[i - 1].b ? { ...el, a: linked[i - 1].b } : el));
  const last = linked[linked.length - 1];
  if (closed && last && last.b !== linked[0].a) linked[linked.length - 1] = { ...last, b: linked[0].a };
  return { els: linked, closed };
}

/** Largest gap between a drawn arc and its samples. The DXF stores the exact arc whatever the samples are. */
const ARC_TOLERANCE_M = 0.003;
const MAX_ARC_STEP = 2 * Math.PI / 180;
const MAX_ARC_SAMPLES = 360;

const samePosition = (a: readonly number[], b: readonly number[]) => a[0] === b[0] && a[1] === b[1];

/** Read a stored line. Runs recorded in `corner_fit_arcs` become true arcs, as the DXF export reads them. */
export function decodePath(points: readonly LngLat[], properties: Record<string, unknown>, frame: WorkFrame): Path {
  const nodes = points.map((ll): Node => ({ p: frame.toLocal(ll), ll }));
  const spans = new Map<number, number>();
  const arcs = properties.corner_fit_arcs;
  if (Array.isArray(arcs)) {
    for (const samples of arcs as unknown[]) {
      if (!Array.isArray(samples) || samples.length < 3) continue;
      const start = points.findIndex((_, i) => i + samples.length <= points.length
        && samples.every((sample: unknown, k) => Array.isArray(sample) && samePosition(points[i + k], sample as number[])));
      if (start >= 0 && !spans.has(start)) spans.set(start, start + samples.length - 1);
    }
  }
  const els: Element[] = [];
  for (let i = 0; i < nodes.length - 1;) {
    const end = spans.get(i);
    if (end !== undefined) {
      const el = arcThrough(nodes[i], nodes[(i + end) >> 1].p, nodes[end]);
      if (el.kind === 'arc') {
        els.push({ ...el, samples: points.slice(i, end + 1) });
        i = end;
        continue;
      }
    }
    if (dist(nodes[i].p, nodes[i + 1].p) > 0) els.push(line(nodes[i], nodes[i + 1]));
    i++;
  }
  const closed = els.length > 1 && samePosition(points[0], points[points.length - 1]);
  return { els, closed };
}

function arcSamples(el: ArcElement, frame: WorkFrame): LngLat[] {
  if (el.samples) return el.samples;
  const step = Math.min(MAX_ARC_STEP, 2 * Math.acos(Math.max(0, 1 - ARC_TOLERANCE_M / Math.max(el.r, ARC_TOLERANCE_M))));
  const steps = Math.min(MAX_ARC_SAMPLES, Math.max(8, Math.ceil(Math.abs(el.sweep) / step)));
  const inner = Array.from({ length: steps - 1 }, (_, i) => frame.toLngLat(pointAt(el, (i + 1) / steps)));
  return [stored(el.a, frame), ...inner, stored(el.b, frame)];
}

export const stored = (n: Node, frame: WorkFrame): LngLat => n.ll ?? frame.toLngLat(n.p);

/** The stored form of a path: its vertices, with every arc sampled and listed so it stays an arc in the DXF. */
export function encodePath(path: Path, frame: WorkFrame): { points: LngLat[]; arcs: LngLat[][] } {
  const points: LngLat[] = [];
  const arcs: LngLat[][] = [];
  // Elements share vertices. A new vertex must be converted once, or the two copies could differ in the last digit.
  const known = new Map<Node, LngLat>();
  const at = (n: Node) => {
    let ll = known.get(n);
    if (!ll) known.set(n, ll = stored(n, frame));
    return ll;
  };
  for (const [i, el] of path.els.entries()) {
    const start = points.at(-1) ?? at(el.a);
    if (!points.length) points.push(start);
    const last = path.closed && i === path.els.length - 1;
    const end = last ? points[0] : at(el.b);
    if (el.kind === 'line') {
      if (!samePosition(start, end)) points.push(end);
    } else {
      const inner = arcSamples(el, frame).slice(1, -1);
      const samples = [start, ...inner, end];
      arcs.push(samples);
      points.push(...samples.slice(1));
    }
  }
  return { points, arcs };
}

/** Straight-sided outline of a path, for drawing and for checks that work on vertices. */
export function flatten(path: Path, tolerance = 0.02): Vec[] {
  const out: Vec[] = path.els.length ? [path.els[0].a.p] : [];
  for (const el of path.els) {
    if (el.kind === 'arc') {
      const step = Math.min(Math.PI / 12, 2 * Math.acos(Math.max(0, 1 - tolerance / Math.max(el.r, tolerance))));
      const count = Math.min(MAX_ARC_SAMPLES, Math.max(2, Math.ceil(Math.abs(el.sweep) / step)));
      for (let i = 1; i < count; i++) out.push(pointAt(el, i / count));
    }
    out.push(el.b.p);
  }
  return out;
}

export const pathLength = (path: Path) => path.els.reduce((total, el) => total + elementLength(el), 0);

/** Vertices in order. A closed path lists its first vertex once. */
export function pathNodes(path: Path): Node[] {
  if (!path.els.length) return [];
  const nodes = [path.els[0].a, ...path.els.map(el => el.b)];
  return path.closed ? nodes.slice(0, -1) : nodes;
}

export function pathFromNodes(nodes: readonly Node[], closed = false): Path {
  const els: Element[] = [];
  for (let i = 1; i < nodes.length; i++) if (dist(nodes[i - 1].p, nodes[i].p) > SAME_POINT_M / 10) els.push(line(nodes[i - 1], nodes[i]));
  if (closed && nodes.length > 2) els.push(line(nodes[nodes.length - 1], nodes[0]));
  return { els, closed: closed && nodes.length > 2 };
}

export const pathFromPoints = (points: readonly Vec[], closed = false) => pathFromNodes(points.map(p => node(p)), closed);

export const reversePath = (path: Path): Path => ({ ...path, els: path.els.map(reversed).reverse() });

/** A place on a path: element index plus the fraction along it. 2.5 is halfway along the third element. */
export type PathParam = number;

export interface PathHit { param: PathParam; el: number; t: number; p: Vec; distance: number }

export function closestOnPath(path: Path, p: Vec): PathHit | null {
  let best: PathHit | null = null;
  path.els.forEach((el, i) => {
    const t = closestParam(el, p), at = pointAt(el, t), distance = dist(at, p);
    if (!best || distance < best.distance) best = { param: i + t, el: i, t, p: at, distance };
  });
  return best;
}

export function paramAt(path: Path, param: PathParam): { el: number; t: number } {
  const el = Math.max(0, Math.min(path.els.length - 1, Math.floor(param)));
  return { el, t: Math.max(0, Math.min(1, param - el)) };
}

export function pointOnPath(path: Path, param: PathParam): Vec {
  const { el, t } = paramAt(path, param);
  return pointAt(path.els[el], t);
}

/** Distance from the start of the path, in metres. */
export function stationOf(path: Path, param: PathParam) {
  const { el, t } = paramAt(path, param);
  return path.els.slice(0, el).reduce((total, item) => total + elementLength(item), 0) + elementLength(path.els[el]) * t;
}

export function paramOfStation(path: Path, station: number): PathParam {
  let left = Math.max(0, station);
  for (let i = 0; i < path.els.length; i++) {
    const size = elementLength(path.els[i]);
    if (left <= size || i === path.els.length - 1) return i + Math.min(1, size ? left / size : 0);
    left -= size;
  }
  return 0;
}

/** The open piece between two places. On a closed path `from` may be after `to`, which goes through the start. */
export function subPath(path: Path, from: PathParam, to: PathParam): Path {
  const count = path.els.length;
  if (path.closed && from >= to) {
    const tail = subPath({ ...path, closed: false }, from, count), head = subPath({ ...path, closed: false }, 0, to);
    return { els: [...tail.els, ...head.els], closed: false };
  }
  const els: Element[] = [];
  for (let i = 0; i < count; i++) {
    const a = Math.max(0, from - i), b = Math.min(1, to - i);
    if (b - a <= 0) continue;
    const part = subElement(path.els[i], a, b);
    if (elementLength(part) > SAME_POINT_M / 10) els.push(part);
  }
  return pathOf(els);
}

export interface PathCrossing { p: Vec; a: PathParam; b: PathParam }

export function pathCrossings(a: Path, b: Path): PathCrossing[] {
  const boxes = b.els.map(elementBox);
  const found: PathCrossing[] = [];
  a.els.forEach((ea, i) => {
    const box = elementBox(ea);
    b.els.forEach((eb, k) => {
      if (!boxesTouch(box, boxes[k], 1e-6)) return;
      for (const hit of crossings(ea, eb)) {
        const entry = { p: hit.p, a: i + Math.max(0, Math.min(1, hit.ta)), b: k + Math.max(0, Math.min(1, hit.tb)) };
        // A crossing at a shared vertex is reported by both elements that meet there.
        if (!found.some(other => dist(other.p, entry.p) < SAME_POINT_M && Math.abs(other.a - entry.a) < 1.001 && Math.abs(other.b - entry.b) < 1.001)) found.push(entry);
      }
    });
  });
  return found;
}

/** Places where a path crosses or touches itself, apart from its own joints. */
export function selfCrossings(path: Path): Vec[] {
  const boxes = path.els.map(elementBox);
  const found: Vec[] = [];
  const count = path.els.length;
  for (let i = 0; i < count; i++) {
    for (let k = i + 1; k < count; k++) {
      if (!boxesTouch(boxes[i], boxes[k], 1e-6)) continue;
      const joints = [k === i + 1 ? path.els[i].b.p : null, path.closed && i === 0 && k === count - 1 ? path.els[0].a.p : null];
      for (const hit of crossings(path.els[i], path.els[k])) {
        if (!joints.some(joint => joint && dist(joint, hit.p) < SAME_POINT_M * 10)) found.push(hit.p);
      }
      // Two neighbours that fold back onto each other overlap without crossing.
      if (k === i + 1 && path.els[i].kind === 'line' && path.els[k].kind === 'line'
        && dot(tangentAt(path.els[i], 1), tangentAt(path.els[k], 0)) < -1 + 1e-10) found.push(path.els[i].b.p);
    }
  }
  return found;
}

/** Signed area of a closed path, arcs included. Positive when it runs counter-clockwise. */
export function signedArea(path: Path) {
  if (!path.els.length) return 0;
  const origin = path.els[0].a.p;
  return path.els.reduce((total, el) => {
    total += cross(sub(el.a.p, origin), sub(el.b.p, origin)) / 2;
    return el.kind === 'arc' ? total + el.r ** 2 * (el.sweep - Math.sin(el.sweep)) / 2 : total;
  }, 0);
}

/** The centre of a closed outline by area. */
export function centroid(path: Path): Vec | null {
  const points = flatten(path, 0.01), origin = points[0];
  if (!origin) return null;
  let area = 0, sum: Vec = [0, 0];
  for (let i = 1; i < points.length; i++) {
    const a = sub(points[i - 1], origin), b = sub(points[i], origin), part = cross(a, b);
    area += part;
    sum = add(sum, mul(add(a, b), part));
  }
  return Math.abs(area) < 1e-9 ? null : add(origin, mul(sum, 1 / (3 * area)));
}

/** Map every position of a path. `scale` is the change in size, negative for a mirror image. */
export function transformPath(path: Path, move: (p: Vec) => Vec, scale = 1): Path {
  const moved = new Map<Node, Node>();
  const of = (n: Node) => {
    let next = moved.get(n);
    if (!next) moved.set(n, next = node(move(n.p)));
    return next;
  };
  return {
    closed: path.closed,
    els: path.els.map((el): Element => el.kind === 'line' ? line(of(el.a), of(el.b))
      : { kind: 'arc', a: of(el.a), b: of(el.b), c: move(el.c), r: el.r * Math.abs(scale), sweep: scale < 0 ? -el.sweep : el.sweep }),
  };
}

/** Close a path with a straight piece, or mark it closed when the ends already meet. */
export function closePath(path: Path): Path {
  if (path.closed || path.els.length < 2) return path;
  const first = path.els[0], last = path.els[path.els.length - 1];
  if (dist(first.a.p, last.b.p) <= SAME_POINT_M) {
    return { closed: true, els: [...path.els.slice(0, -1), { ...last, b: first.a }] };
  }
  return { closed: true, els: [...path.els, line(last.b, first.a)] };
}

/** A whole circle as two half arcs, the way a closed LWPOLYLINE stores it. */
export function circlePath(c: Vec, r: number): Path {
  const a = node([c[0] + r, c[1]]), b = node([c[0] - r, c[1]]);
  return { closed: true, els: [
    { kind: 'arc', a, b, c, r, sweep: TAU / 2 }, { kind: 'arc', a: b, b: a, c, r, sweep: TAU / 2 },
  ] };
}
