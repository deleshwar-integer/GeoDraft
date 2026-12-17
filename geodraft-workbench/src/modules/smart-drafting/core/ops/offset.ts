import { closestParam, crossings, elementLength, line, node, pointAt, SAME_POINT_M, tangentAt, type Element, type Node } from '../geometry/element';
import { closestOnPath, flatten, selfCrossings, type Path } from '../geometry/path';
import { add, cross, dist, dot, mul, perp, sub, type Vec } from '../geometry/vec';
import { fail, ok, type Result } from './result';

/** A corner sharper than this is cut off square instead of growing a long spike. */
const MITRE_LIMIT = 4;

/** One element moved sideways. Positive is to the left of travel. Null when an arc would shrink to nothing. */
function offsetElement(el: Element, d: number): Element | null {
  const shift = (t: number) => node(add(pointAt(el, t), mul(perp(tangentAt(el, t)), d)));
  if (el.kind === 'line') return line(shift(0), shift(1));
  const r = el.r - d * Math.sign(el.sweep);
  return r <= SAME_POINT_M ? null : { kind: 'arc', a: shift(0), b: shift(1), c: el.c, r, sweep: el.sweep };
}

/** The same element with new ends, or null when that would make it run backwards. */
function withEnds(el: Element, a: Node, b: Node): Element | null {
  if (el.kind === 'line') return dot(sub(b.p, a.p), sub(el.b.p, el.a.p)) > 0 ? line(a, b) : null;
  const from = closestParam(el, a.p, true), to = closestParam(el, b.p, true);
  return to > from ? { kind: 'arc', a, b, c: el.c, r: el.r, sweep: el.sweep * (to - from) } : null;
}

/** Where two neighbouring offset pieces meet: one position, or two when the corner is cut off square. */
function joint(a: Element, b: Element, corner: Vec, d: number): Node[] {
  if (dist(a.b.p, b.a.p) <= SAME_POINT_M) return [a.b];
  const hits = crossings(a, b, true, true).map(hit => hit.p).sort((p, q) => dist(p, corner) - dist(q, corner));
  if (hits.length && dist(hits[0], corner) <= Math.abs(d) * MITRE_LIMIT) return [node(hits[0])];
  return [a.b, b.a];
}

/**
 * A parallel copy at a constant distance. Arcs stay concentric arcs. The result is measured against the original and
 * refused when any part of it is not at the right distance.
 */
export function offsetPath(path: Path, d: number): Result<Path> {
  if (!path.els.length) return fail('The line has no length.');
  if (Math.abs(d) < SAME_POINT_M) return fail('The offset distance must be more than zero.');
  let pieces = path.els.flatMap(source => {
    const el = offsetElement(source, d);
    return el ? [{ source, el }] : [];
  });
  // Short pieces on the inside of a bend turn around. Drop the shortest and let its neighbours meet instead.
  while (pieces.length > (path.closed ? 1 : 0)) {
    const count = pieces.length;
    const joints = pieces.map(({ el, source }, i) =>
      i || path.closed ? joint(pieces[(i - 1 + count) % count].el, el, source.a.p, d) : [el.a]);
    const els: Element[] = [];
    const backwards: typeof pieces = [];
    pieces.forEach((piece, i) => {
      const end = i + 1 < count ? joints[i + 1] : path.closed ? joints[0] : [piece.el.b];
      const el = withEnds(piece.el, joints[i][joints[i].length - 1], end[0]);
      if (!el) backwards.push(piece);
      else els.push(el, ...(end.length === 2 ? [line(end[0], end[1])] : []));
    });
    if (!backwards.length) return checked(path, { els, closed: path.closed }, d);
    const worst = backwards.reduce((a, b) => elementLength(a.source) <= elementLength(b.source) ? a : b);
    pieces = pieces.filter(piece => piece !== worst);
  }
  return fail('The offset is larger than the line can hold. Use a smaller distance.');
}

function checked(source: Path, result: Path, d: number): Result<Path> {
  const tolerance = Math.max(0.001, Math.abs(d) * 1e-4);
  for (const p of flatten(result, 0.005)) {
    if (closestOnPath(source, p)!.distance < Math.abs(d) - tolerance) {
      return fail('The line bends too tightly for this offset. Use a smaller distance, or offset it in parts.');
    }
  }
  if (selfCrossings(result).length) return fail('The offset line would cross itself. Use a smaller distance.');
  return ok(result);
}

/** Which side of the path a position is on: 1 to the left of travel, -1 to the right. */
export function sideOf(path: Path, p: Vec): 1 | -1 {
  const hit = closestOnPath(path, p);
  if (!hit) return 1;
  const direction = tangentAt(path.els[hit.el], hit.t);
  // At a corner the nearest place belongs to two pieces. Their average direction decides.
  const other = hit.t === 0 ? path.els[hit.el - 1] : hit.t === 1 ? path.els[hit.el + 1] : undefined;
  const travel = other ? add(direction, tangentAt(other, hit.t === 0 ? 1 : 0)) : direction;
  return cross(travel, sub(p, hit.p)) >= 0 ? 1 : -1;
}
