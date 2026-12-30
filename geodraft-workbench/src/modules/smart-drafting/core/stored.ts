import type { LngLat } from '../../../shared/types/geo';
import { lockedCoordinates, LOCKED_VERTICES } from './drawing';
import type { WorkFrame } from './geo/work-frame';
import { decodePath, encodePath, pathNodes, type Path } from './geometry/path';
import type { Element, Node } from './geometry/element';
import type { Properties } from './rules/plan';

/** Property in which the DXF export looks for true arcs. */
const ARCS = 'corner_fit_arcs';

/**
 * Coordinates and properties to store for a line. Arcs are listed so the DXF keeps them, locks are kept only for
 * vertices the line still has, and properties set to undefined are removed.
 */
export function storedLine(path: Path, properties: Readonly<Properties>, frame: WorkFrame): { points: LngLat[]; properties: Properties } {
  const { points, arcs } = encodePath(path, frame);
  const next = Object.fromEntries(Object.entries(properties).filter(([key, value]) => value !== undefined && key !== ARCS && key !== LOCKED_VERTICES));
  if (arcs.length) next[ARCS] = arcs;
  const locks = lockedCoordinates(properties).filter(([lng, lat]) => points.some(p => p[0] === lng && p[1] === lat));
  if (locks.length) next[LOCKED_VERTICES] = locks;
  return { points, properties: next };
}

const key = (el: Element) => el.a.ll && el.b.ll ? `${el.kind}|${el.a.ll}|${el.b.ll}|${el.kind === 'arc' ? Math.sign(el.sweep) * Math.round(el.r * 1e4) : ''}` : null;

/**
 * Read coordinates that came back from the engine as a new version of a line. Vertices and pieces that did not change
 * are the same objects as before, so the rules judge only what is new.
 */
export function continuePath(before: Path, points: readonly LngLat[], arcs: unknown, frame: WorkFrame): Path {
  const read = decodePath(points, { [ARCS]: arcs }, frame);
  const nodes = new Map(pathNodes(before).flatMap(n => n.ll ? [[n.ll.join(), n] as const] : []));
  const known = new Map(before.els.flatMap(el => { const name = key(el); return name ? [[name, el] as const] : []; }));
  const own = new Map<Node, Node>();
  const same = (n: Node) => {
    let node = own.get(n);
    if (!node) own.set(n, node = nodes.get(n.ll?.join() ?? '') ?? n);
    return node;
  };
  return { closed: read.closed, els: read.els.map(el => {
    const a = same(el.a), b = same(el.b), old = known.get(key(el) ?? '');
    return old && old.a === a && old.b === b ? old : { ...el, a, b };
  }) };
}
