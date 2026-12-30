import { crossings, elementLength, line, node, SAME_POINT_M, type Element } from '../geometry/element';
import { pathCrossings, reversePath, subPath, type Path, type PathParam } from '../geometry/path';
import { dist, TAU, type Vec } from '../geometry/vec';
import { fail, ok, type Result } from './result';

/** Every place where a path meets one of the cutting lines, in order along the path. */
function cutsAlong(path: Path, cutters: readonly Path[]): PathParam[] {
  const params = cutters.flatMap(cutter => pathCrossings(path, cutter).map(hit => hit.a)).sort((a, b) => a - b);
  return params.filter((param, i) => i === 0 || param - params[i - 1] > 1e-9);
}

/** Remove the part of the path between the cutting lines on each side of the picked place. */
export function trimPath(path: Path, picked: PathParam, cutters: readonly Path[]): Result<Path[]> {
  const cuts = cutsAlong(path, cutters);
  if (!cuts.length) return fail('This line does not meet a cutting line.');
  const before = cuts.filter(cut => cut <= picked).at(-1), after = cuts.find(cut => cut > picked);
  if (path.closed) {
    if (cuts.length < 2) return fail('A closed outline must meet the cutting lines in at least two places.');
    return ok([subPath(path, after ?? cuts[0], before ?? cuts[cuts.length - 1])]);
  }
  const parts = [before === undefined ? null : subPath(path, 0, before), after === undefined ? null : subPath(path, after, path.els.length)]
    .filter((part): part is Path => !!part?.els.length);
  return parts.length ? ok(parts) : fail('Nothing of this line would be left. Use ERASE to remove it.');
}

/** Lengthen one end until it meets a boundary line. */
export function extendPath(path: Path, fromStart: boolean, boundaries: readonly Path[]): Result<{ path: Path; added: number; at: Vec }> {
  if (path.closed) return fail('A closed outline has no end to extend.');
  const work = fromStart ? reversePath(path) : path;
  const last = work.els[work.els.length - 1], size = elementLength(last);
  const turn = last.kind === 'arc' ? TAU / Math.abs(last.sweep) : Infinity;
  let best: { t: number; p: Vec } | null = null;
  for (const edge of boundaries.flatMap(boundary => boundary.els)) {
    for (const { ta, p } of crossings(last, edge, true, false)) {
      // An arc reaches a place behind its start by going on around the circle.
      const t = ta < 0 && last.kind === 'arc' ? ta + turn : ta;
      if ((t - 1) * size > SAME_POINT_M && t < turn && (!best || t < best.t)) best = { t, p };
    }
  }
  if (!best) return fail('This end does not reach a boundary line.');
  const end = node(best.p);
  const longer: Element = last.kind === 'line' ? line(last.a, end)
    : { kind: 'arc', a: last.a, b: end, c: last.c, r: last.r, sweep: last.sweep * best.t };
  const next: Path = { closed: false, els: [...work.els.slice(0, -1), longer] };
  return ok({ path: fromStart ? reversePath(next) : next, added: (best.t - 1) * size, at: best.p });
}

/** Cut a path at one place, or remove what lies between two. */
export function breakPath(path: Path, first: PathParam, second: PathParam): Result<Path[]> {
  const from = Math.min(first, second), to = Math.max(first, second);
  if (path.closed) {
    if (to - from < 1e-9) return fail('A closed outline needs two different break points.');
    // As in AutoCAD, the part going from the first point to the second is removed.
    return ok([subPath(path, second, first)]);
  }
  const parts = [subPath(path, 0, from), subPath(path, to, path.els.length)].filter(part => part.els.length);
  if (!parts.length) return fail('Nothing of this line would be left. Use ERASE to remove it.');
  if (parts.length === 1 && to - from < 1e-9) return fail('The break point is at the end of the line.');
  return ok(parts);
}

/** The shorter list followed by the longer one, sharing the vertex where they touch or with a straight piece between. */
function connect(a: readonly Element[], b: readonly Element[]): { els: Element[]; bridged: boolean } {
  const from = a[a.length - 1].b, to = b[0].a;
  if (dist(from.p, to.p) > SAME_POINT_M) return { els: [...a, line(from, to), ...b], bridged: true };
  const [first, ...rest] = b;
  // The first coordinate of an arc's stored samples is the vertex that is being replaced.
  return { els: [...a, first.kind === 'arc' ? { ...first, a: from, samples: undefined } : { ...first, a: from }, ...rest], bridged: false };
}

export interface Joined {
  path: Path;
  /** How many gaps were closed with a straight piece. */
  bridged: number;
}

/**
 * Join paths end to end into one. Ends must touch, or be within `gap`, in which case a straight piece bridges them.
 * No existing vertex moves.
 */
export function joinPaths(paths: readonly Path[], gap = 0): Result<Joined> {
  if (paths.length < 2) return fail('Select at least two lines to join.');
  if (paths.some(path => path.closed)) return fail('A closed outline cannot be joined to another line.');
  const reach = Math.max(gap, SAME_POINT_M);
  const left = new Set(paths.slice(1));
  let chain: Element[] = [...paths[0].els], bridged = 0;
  while (left.size) {
    const start = chain[0].a.p, end = chain[chain.length - 1].b.p;
    const options = [...left].flatMap(path => {
      const a = path.els[0].a.p, b = path.els[path.els.length - 1].b.p;
      return [{ path, size: dist(end, a), atEnd: true, flip: false }, { path, size: dist(end, b), atEnd: true, flip: true },
        { path, size: dist(start, b), atEnd: false, flip: false }, { path, size: dist(start, a), atEnd: false, flip: true }];
    }).filter(option => option.size <= reach);
    if (!options.length) {
      return fail(`${left.size} of the lines ${left.size === 1 ? 'does' : 'do'} not touch the others. Enter a gap distance to bridge them.`);
    }
    const best = options.reduce((a, b) => b.size < a.size - 1e-9 ? b : a);
    left.delete(best.path);
    const { els } = best.flip ? reversePath(best.path) : best.path;
    const next = best.atEnd ? connect(chain, els) : connect(els, chain);
    chain = next.els;
    if (next.bridged) bridged++;
  }
  const first = chain[0], last = chain[chain.length - 1];
  const closed = chain.length > 1 && dist(first.a.p, last.b.p) <= SAME_POINT_M;
  if (closed) chain[chain.length - 1] = last.kind === 'arc' ? { ...last, b: first.a, samples: undefined } : { ...last, b: first.a };
  return ok({ path: { els: chain, closed }, bridged });
}

/** True when a position is nearer to the start of the path than to its end. */
export const nearerStart = ({ els }: Path, p: Vec) => dist(els[0].a.p, p) < dist(els[els.length - 1].b.p, p);
