import { arc, arcThrough, elementLength, line, node, SAME_POINT_M, subElement, type Element, type Node } from '../geometry/element';
import { pathNodes, stationOf, type Path, type PathParam } from '../geometry/path';
import { add, lerp, mul, perp, sub, type Vec } from '../geometry/vec';
import { fail, ok, type Result } from './result';

/** The arc between two positions that turns by `sweep`. */
export function arcBetween(a: Node, b: Node, sweep: number): Element {
  if (Math.abs(sweep) < 1e-9) return line(a, b);
  // The centre lies on the perpendicular through the middle of the chord.
  const offset = mul(perp(sub(b.p, a.p)), 1 / (2 * Math.tan(sweep / 2)));
  return arc(a, b, add(lerp(a.p, b.p, 0.5), offset), sweep);
}

/** Put new nodes in place of old ones. Arcs keep the angle they turn through, as a stretched CAD polyline does. */
export function replaceNodes(path: Path, replacement: ReadonlyMap<Node, Node>): Path {
  if (!replacement.size) return path;
  return {
    closed: path.closed,
    els: path.els.map((el): Element => {
      const a = replacement.get(el.a) ?? el.a, b = replacement.get(el.b) ?? el.b;
      if (a === el.a && b === el.b) return el;
      return el.kind === 'line' ? line(a, b) : arcBetween(a, b, el.sweep);
    }),
  };
}

/** Move some vertices. Every other vertex keeps its stored coordinate exactly. */
export function moveNodes(path: Path, indexes: Iterable<number>, move: (p: Vec, index: number) => Vec): Path {
  const nodes = pathNodes(path);
  const replacement = new Map<Node, Node>();
  for (const index of indexes) {
    const old = nodes[index];
    if (!old) continue;
    const p = move(old.p, index);
    if (p[0] !== old.p[0] || p[1] !== old.p[1]) replacement.set(old, node(p));
  }
  return replaceNodes(path, replacement);
}

/** Add a vertex. Without `at` the shape does not change. */
export function insertNode(path: Path, param: PathParam, at?: Vec): Path {
  const index = Math.min(path.els.length - 1, Math.floor(param)), t = param - index, el = path.els[index];
  if (t * elementLength(el) < SAME_POINT_M || (1 - t) * elementLength(el) < SAME_POINT_M) return path;
  const first = subElement(el, 0, t), second = subElement(el, t, 1);
  const next: Path = { ...path, els: [...path.els.slice(0, index), first, { ...second, a: first.b }, ...path.els.slice(index + 1)] };
  return at ? replaceNodes(next, new Map([[first.b, node(at)]])) : next;
}

/** Remove a vertex. Its neighbours are joined by a straight piece. */
export function deleteNode(path: Path, index: number): Result<Path> {
  const { els } = path, count = els.length;
  if (path.closed) {
    if (count <= 3) return fail('A closed outline needs at least three corners.');
    if (index === 0) return ok({ closed: true, els: [...els.slice(1, -1), line(els[count - 1].a, els[0].b)] });
    return ok({ closed: true, els: [...els.slice(0, index - 1), line(els[index - 1].a, els[index].b), ...els.slice(index + 1)] });
  }
  if (count === 1) return fail('A line needs at least two vertices. Use ERASE to remove the line.');
  if (index === 0) return ok({ ...path, els: els.slice(1) });
  if (index === count) return ok({ ...path, els: els.slice(0, -1) });
  return ok({ ...path, els: [...els.slice(0, index - 1), line(els[index - 1].a, els[index].b), ...els.slice(index + 1)] });
}

/** Bend a piece so it passes through a point, or make it straight. */
export function bendElement(path: Path, index: number, through: Vec | null): Path {
  const el = path.els[index];
  const next = through ? arcThrough(el.a, through, el.b) : line(el.a, el.b);
  return { ...path, els: path.els.map((item, i) => i === index ? next : item) };
}

export const FALLOFFS = {
  linear: (x: number) => 1 - x,
  smooth: (x: number) => (1 + Math.cos(Math.PI * x)) / 2,
  sharp: (x: number) => (1 - x) ** 2,
} as const;
export type Falloff = keyof typeof FALLOFFS;

export interface DeformOptions {
  /** How far along the line the movement reaches, in metres. */
  influenceM: number;
  falloff: Falloff;
  /** At most this many vertices move on each side of the grabbed one. */
  maxVertices?: number;
  /** Vertices that stay put. The movement fades to nothing before the first one on each side. */
  anchors?: ReadonlySet<number>;
}

/** Share of the movement each vertex gets, by distance along the line and not by counting vertices. */
export function deformWeights(path: Path, grabbed: readonly number[], options: DeformOptions): Map<number, number> {
  const count = pathNodes(path).length;
  const stations = Array.from({ length: count }, (_, i) => stationOf(path, i));
  const anchors = options.anchors ?? new Set<number>();
  const weights = new Map<number, number>();
  for (const start of grabbed) {
    if (anchors.has(start)) continue;
    weights.set(start, 1);
    for (const side of [-1, 1]) {
      let reach = options.influenceM;
      for (let i = start + side; i >= 0 && i < count; i += side) {
        if (anchors.has(i)) { reach = Math.min(reach, Math.abs(stations[i] - stations[start])); break; }
      }
      let used = 0;
      for (let i = start + side; i >= 0 && i < count && used < (options.maxVertices ?? Infinity); i += side, used++) {
        const distance = Math.abs(stations[i] - stations[start]);
        if (distance >= reach) break;
        weights.set(i, Math.max(weights.get(i) ?? 0, FALLOFFS[options.falloff](distance / reach)));
      }
    }
  }
  return weights;
}

/** Move the grabbed vertices by `delta` and ease their neighbours along with them. */
export function deform(path: Path, grabbed: readonly number[], delta: Vec, options: DeformOptions): { path: Path; weights: Map<number, number> } {
  const weights = deformWeights(path, grabbed, options);
  return { weights, path: moveNodes(path, weights.keys(), (p, i) => add(p, mul(delta, weights.get(i)!))) };
}
