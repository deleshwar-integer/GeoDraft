import type { LngLat } from '../../../../shared/types/geo';
import { around, type Drawing, type Entity } from '../drawing';
import { closestParam, crossings, elementLength, line, node, pointAt, quadrantParam, SAME_POINT_M, tangentAt, type Element } from '../geometry/element';
import { centroid } from '../geometry/path';
import { add, angleOf, cross, dist, dot, len, mul, polar, sub, unit, type Vec } from '../geometry/vec';

/**
 * Snap modes in order of preference. `tier` decides first: a lower tier always wins over a higher one, whatever the
 * distance. Inside a tier the nearest candidate wins, and the order here breaks ties.
 */
export const SNAP_MODES = {
  END: { name: 'Endpoint', tier: 0 },
  NOD: { name: 'Node', tier: 0 },
  INT: { name: 'Intersection', tier: 0 },
  INS: { name: 'Insertion point', tier: 0 },
  MID: { name: 'Midpoint', tier: 0 },
  CEN: { name: 'Center', tier: 0 },
  QUA: { name: 'Quadrant', tier: 0 },
  GCEN: { name: 'Geometric center', tier: 0 },
  PER: { name: 'Perpendicular', tier: 1 },
  TAN: { name: 'Tangent', tier: 1 },
  APP: { name: 'Apparent intersection', tier: 1 },
  EXT: { name: 'Extension', tier: 2 },
  PAR: { name: 'Parallel', tier: 2 },
  NEA: { name: 'Nearest', tier: 3 },
} as const;
export type SnapMode = keyof typeof SNAP_MODES;
/** Alignment with an acquired point. It is a snap result but not a mode the user lists. */
export type SnapKind = SnapMode | 'TRACK';

export const DEFAULT_MODES: readonly SnapMode[] = ['END', 'NOD', 'INT', 'MID', 'CEN', 'EXT', 'PER'];

/** A position that is not part of a line: a survey point, a checkpoint, a reference coordinate or a label. */
export interface SnapPoint {
  id: string;
  p: Vec;
  ll?: LngLat;
  kind: 'node' | 'insertion';
  label: string;
  /** A place the engine chose to measure at. It was not surveyed, so an endpoint or a survey point near it goes first. */
  computed?: boolean;
}

/** A point the cursor rested on. Extension, parallel and tracking lines start from it. */
export interface Acquired {
  p: Vec;
  /** Directions of the pieces that meet there. */
  directions: Vec[];
}

export interface SnapRequest {
  cursor: Vec;
  /** Metres on the ground per screen pixel. */
  pixel: number;
  aperturePx: number;
  modes: ReadonlySet<SnapMode>;
  drawing: Drawing;
  /** Lines that may be snapped to. Hidden layers are left out here, locked ones are not. */
  accept(entity: Entity): boolean;
  points?: readonly SnapPoint[];
  /** Reference lines that are not part of the drawing. */
  references?: Drawing;
  /** The last point placed. Perpendicular, tangent and parallel snaps need it. */
  from?: Vec;
  acquired?: readonly Acquired[];
  /** Directions in which alignment paths leave an acquired point, in radians. Empty when tracking is off. */
  trackAngles?: readonly number[];
  previous?: Snap | null;
  /** The line being edited, which must not snap to itself. */
  exclude?: ReadonlySet<string>;
}

export interface Snap {
  kind: SnapKind;
  p: Vec;
  /** The exact stored coordinate, when the snap is on an existing vertex or point. */
  ll?: LngLat;
  label: string;
  entity?: Entity;
  /** Dashed lines that show what the position is aligned with. */
  guides: [Vec, Vec][];
  /** True when nothing is really there: an apparent intersection or a place on an extension. */
  visual: boolean;
  key: string;
}

/** A snap must be this much closer than the current one to replace it, so the marker does not flicker. */
const STICKY_PX = 3;
/** Crossings are only searched between this many nearby pieces. */
const MAX_PIECES = 60;

interface Piece { entity: Entity; el: Element; index: number; gap: number }

/** Every candidate within the aperture, best first. The order depends only on the request. */
export function snapCandidates(request: SnapRequest): Snap[] {
  const { cursor, pixel, aperturePx, modes, from } = request, reach = aperturePx * pixel;
  const found: (Snap & { gap: number; tier: number; rank: number })[] = [];
  const order = Object.keys(SNAP_MODES);
  const offer = (kind: SnapKind, p: Vec, source: string, extra: Partial<Snap> & { tier?: number } = {}, gap = dist(p, cursor)) => {
    if (gap > reach || (kind !== 'TRACK' && !modes.has(kind))) return;
    found.push({
      kind, p, guides: [], visual: false, label: kind === 'TRACK' ? 'Tracking' : SNAP_MODES[kind].name, key: `${kind}:${source}`,
      gap, tier: kind === 'TRACK' ? 2 : SNAP_MODES[kind].tier, rank: kind === 'TRACK' ? order.length : order.indexOf(kind), ...extra,
    });
  };

  const pieces: Piece[] = [];
  for (const drawing of [request.drawing, request.references]) {
    for (const { entity, el: index } of drawing?.elementsIn(around(cursor, reach)) ?? []) {
      if (request.exclude?.has(entity.id) || !request.accept(entity)) continue;
      const el = entity.path.els[index], gap = dist(pointAt(el, closestParam(el, cursor)), cursor);
      if (gap <= reach) pieces.push({ entity, el, index, gap });
    }
  }
  pieces.sort((a, b) => a.gap - b.gap);
  pieces.length = Math.min(pieces.length, MAX_PIECES);

  for (const { entity, el, index } of pieces) {
    const name = `${entity.id}/${index}`, at = { entity };
    offer('END', el.a.p, `${name}a`, { ...at, ll: el.a.ll });
    offer('END', el.b.p, `${name}b`, { ...at, ll: el.b.ll });
    offer('MID', pointAt(el, 0.5), name, at);
    const near = pointAt(el, closestParam(el, cursor));
    offer('NEA', near, entity.id, at);
    if (el.kind === 'arc') {
      // Pointing at the curve finds its centre too, the way CAD users expect.
      offer('CEN', el.c, name, at, dist(near, cursor) + reach / 2);
      for (let quarter = 0; quarter < 4; quarter++) {
        const t = quadrantParam(el, quarter);
        if (t !== null) offer('QUA', pointAt(el, t), `${name}q${quarter}`, at);
      }
    }
    if (from) {
      const t = closestParam(el, from, true), foot = pointAt(el, t);
      if (t >= -1e-9 && t <= 1 + 1e-9 && dist(foot, from) > SAME_POINT_M) offer('PER', foot, name, { ...at, guides: [[from, foot]] });
      if (el.kind === 'arc' && dist(from, el.c) > el.r) {
        const toCentre = sub(el.c, from), half = Math.acos(el.r / len(toCentre));
        for (const side of [half, -half]) {
          const touch = add(el.c, polar(angleOf(mul(toCentre, -1)) + side, el.r)), turn = closestParam(el, touch, true);
          if (turn >= 0 && turn <= 1) offer('TAN', touch, `${name}t${side > 0 ? 1 : 2}`, { ...at, guides: [[from, touch]] });
        }
      }
    }
  }
  for (const drawing of [request.drawing, request.references]) {
    for (const { entity, el, p } of drawing?.centresIn(around(cursor, reach)) ?? []) {
      if (!request.exclude?.has(entity.id) && request.accept(entity)) offer(el < 0 ? 'GCEN' : 'CEN', p, `${entity.id}/${el}`, { entity });
    }
  }
  if (modes.has('GCEN')) {
    for (const entity of new Set(pieces.filter(piece => piece.entity.path.closed).map(piece => piece.entity))) {
      const centre = centroid(entity.path);
      // The outline can be far from its centre, so pointing at the outline is enough.
      if (centre) offer('GCEN', centre, `${entity.id}/-1`, { entity }, reach * 0.9);
    }
  }
  if (modes.has('INT') || modes.has('APP')) {
    pieces.forEach((a, i) => pieces.slice(i + 1).forEach(b => {
      const joined = a.entity === b.entity && (Math.abs(a.index - b.index) === 1 || a.entity.path.closed);
      for (const hit of crossings(a.el, b.el, true, true)) {
        const real = [[hit.ta, a.el], [hit.tb, b.el]].every(([t, el]) => {
          const slack = SAME_POINT_M / elementLength(el as Element);
          return (t as number) >= -slack && (t as number) <= 1 + slack;
        });
        const name = `${a.entity.id}/${a.index}x${b.entity.id}/${b.index}`;
        if (real && !joined) offer('INT', hit.p, name, { entity: a.entity });
        else if (!real) offer('APP', hit.p, name, { entity: a.entity, visual: true, guides: [[pointAt(a.el, 0.5), hit.p], [pointAt(b.el, 0.5), hit.p]] });
      }
    }));
  }
  for (const { id, p, ll, kind, label, computed } of request.points ?? []) offer(kind === 'node' ? 'NOD' : 'INS', p, id, { ll, label, ...(computed && { tier: 1 }) });

  for (const guide of alignments(request)) {
    const foot = add(guide.origin, mul(guide.direction, dot(sub(cursor, guide.origin), guide.direction)));
    if (guide.oneWay && dot(sub(foot, guide.origin), guide.direction) < 0) continue;
    if (dist(foot, guide.origin) > pixel) offer(guide.kind, foot, guide.key, { guides: [[guide.origin, foot]], visual: true });
  }
  // Two alignment lines that cross near the cursor are a better target than either alone.
  const guides = alignments(request);
  guides.forEach((a, i) => guides.slice(i + 1).forEach(b => {
    if (Math.abs(cross(a.direction, b.direction)) < 1e-6) return;
    const [hit] = crossings(line(node(a.origin), node(add(a.origin, a.direction))), line(node(b.origin), node(add(b.origin, b.direction))), true, true);
    if (!hit || (a.oneWay && hit.ta < 0) || (b.oneWay && hit.tb < 0)) return;
    const kind = a.kind === 'EXT' || b.kind === 'EXT' ? 'EXT' : a.kind;
    offer(kind, hit.p, `${a.key}+${b.key}`, { tier: 1, guides: [[a.origin, hit.p], [b.origin, hit.p]], visual: true });
  }));

  const held = request.previous?.key;
  // Thousandths of a pixel, so rounding noise cannot change the order.
  const score = (item: typeof found[number]) => Math.round(item.gap / pixel * 1000) / 1000 - (item.key === held ? STICKY_PX : 0);
  return found.sort((a, b) => a.tier - b.tier || score(a) - score(b) || a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(({ gap: _gap, tier: _tier, rank: _rank, ...snap }) => snap);
}

export const snapTo = (request: SnapRequest): Snap | null => snapCandidates(request)[0] ?? null;

interface Alignment { kind: 'EXT' | 'PAR' | 'TRACK'; origin: Vec; direction: Vec; oneWay: boolean; key: string }

function alignments({ acquired = [], trackAngles = [], from, modes, pixel }: SnapRequest): Alignment[] {
  return acquired.flatMap(({ p, directions }, i): Alignment[] => {
    const lines: Alignment[] = trackAngles.map((angle, k) => ({ kind: 'TRACK', origin: p, direction: polar(angle), oneWay: false, key: `track${i}/${k}` }));
    if (modes.has('EXT')) directions.forEach((direction, k) => lines.push({ kind: 'EXT', origin: p, direction, oneWay: true, key: `ext${i}/${k}` }));
    if (modes.has('PAR') && from && dist(from, p) > pixel) {
      directions.forEach((direction, k) => lines.push({ kind: 'PAR', origin: from, direction, oneWay: false, key: `par${i}/${k}` }));
    }
    return lines;
  });
}

/** What tracking needs to know about a place: which ways the pieces that end there would carry on. */
export function acquire(drawing: Drawing, p: Vec, accept: (entity: Entity) => boolean): Acquired {
  const directions: Vec[] = [];
  for (const { entity, el: index } of drawing.elementsIn(around(p, SAME_POINT_M * 10))) {
    if (!accept(entity)) continue;
    const el = entity.path.els[index];
    if (dist(el.a.p, p) < SAME_POINT_M * 10) directions.push(mul(tangentAt(el, 0), -1));
    if (dist(el.b.p, p) < SAME_POINT_M * 10) directions.push(tangentAt(el, 1));
  }
  return { p, directions };
}

export interface CursorAids {
  ortho: boolean;
  /** Step in radians, or null when polar tracking is off. */
  polarStep: number | null;
  /** Grid spacing in metres, or null when grid snap is off. `origin` is a grid crossing, and `nearest` finds one where the crossings are not simply steps from there. */
  grid: { spacing: number; origin: Vec; nearest?(p: Vec): Vec | null } | null;
}

export interface AidedCursor {
  p: Vec;
  /** Set when ortho or polar decided the direction. */
  angle: number | null;
}

/** Ortho, polar and grid snap, applied when no object snap is active. */
export function aidCursor(cursor: Vec, base: Vec | undefined, pixel: number, aids: CursorAids): AidedCursor {
  if (base && dist(base, cursor) > 1e-9) {
    const v = sub(cursor, base);
    if (aids.ortho) {
      const p: Vec = Math.abs(v[0]) >= Math.abs(v[1]) ? [cursor[0], base[1]] : [base[0], cursor[1]];
      return { p: alongGrid(p, base, aids), angle: angleOf(sub(p, base)) };
    }
    if (aids.polarStep) {
      const angle = Math.round(angleOf(v) / aids.polarStep) * aids.polarStep, direction = polar(angle);
      const along = dot(v, direction), p = add(base, mul(direction, along));
      if (along > 0 && dist(p, cursor) <= 10 * pixel) return { p: alongGrid(p, base, aids), angle };
    }
  }
  if (!aids.grid) return { p: cursor, angle: null };
  const { spacing, origin, nearest } = aids.grid;
  return { angle: null, p: nearest?.(cursor) ?? [0, 1].map(i => origin[i] + Math.round((cursor[i] - origin[i]) / spacing) * spacing) as Vec };
}

/** With grid snap on as well, the distance along the locked direction goes in whole steps. */
function alongGrid(p: Vec, base: Vec, { grid }: CursorAids): Vec {
  const direction = unit(sub(p, base));
  return grid && direction ? add(base, mul(direction, Math.round(dist(p, base) / grid.spacing) * grid.spacing)) : p;
}
