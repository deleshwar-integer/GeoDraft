import type { LngLat } from '../../../../shared/types/geo';
import type { Drawing, Entity } from '../drawing';
import { arcThrough, boxesTouch, crossings, elementBox, elementLength, line, node, pointAt, tangentAt, type Element, type Node } from '../geometry/element';
import { closestOnPath, paramAt, paramOfStation, pathLength, pathNodes, pointOnPath, stationOf, type Path } from '../geometry/path';
import { add, dist, dot, lerp, mul, perp, sub, unit, type Vec } from '../geometry/vec';
import { insertNode } from './vertices';

/** The two edges of a road and the line down its middle, each possibly in several parts. */
export interface RoadLines {
  key: string;
  name: string;
  kind: 'modeled' | 'BOC' | 'ROW' | 'EOC';
  centre: Entity[];
  edges: Entity[];
}

/** A width measured in the field. `at` is where, or absent when it applies to the whole road. */
export interface VerifiedWidth {
  key: string;
  kind: RoadLines['kind'];
  widthM: number;
  at?: LngLat;
  source: string;
}

const EDGE_KINDS: Record<string, RoadLines['kind']> = {
  road_left_edges: 'modeled', road_right_edges: 'modeled', plat_boc_edges: 'BOC', plat_row_edges: 'ROW', plat_eoc_edges: 'EOC',
};
const CENTRE_LAYERS: Record<string, 'modeled' | 'BOC'> = { road_centerlines: 'modeled', plat_boc_centerlines: 'BOC' };

export const normalKey = (value: unknown) => typeof value === 'string' || typeof value === 'number' ? String(value).trim().toLowerCase().replace(/\s+/g, ' ') : '';

/** Road a line belongs to: the engine's road id for modelled roads, the street name for survey lines. */
export function roadKey({ layer, properties }: Pick<Entity, 'layer' | 'properties'>): string {
  const modeled = EDGE_KINDS[layer] === 'modeled' || CENTRE_LAYERS[layer] === 'modeled';
  return modeled ? normalKey(properties.road_id) : layer in EDGE_KINDS || layer in CENTRE_LAYERS ? normalKey(properties.road) : '';
}

export const edgeKind = (layer: string): RoadLines['kind'] | undefined => EDGE_KINDS[layer];
export const isCentreline = (layer: string) => layer in CENTRE_LAYERS;

/** The road that an edge or centreline is part of, or null when the line stands alone. */
export function roadOf(drawing: Drawing, entity: Entity, kind: RoadLines['kind'] = EDGE_KINDS[entity.layer] ?? CENTRE_LAYERS[entity.layer]): RoadLines | null {
  const key = roadKey(entity);
  if (!key || !kind) return null;
  const centreLayer = kind === 'modeled' ? 'road_centerlines' : 'plat_boc_centerlines';
  const centre: Entity[] = [], edges: Entity[] = [];
  for (const other of drawing.all()) {
    if (roadKey(other) !== key) continue;
    if (other.layer === centreLayer) centre.push(other);
    else if (EDGE_KINDS[other.layer] === kind) edges.push(other);
  }
  const name = String(entity.properties.name ?? entity.properties.road ?? key);
  return { key, name, kind, centre, edges };
}

/** Edges are looked for this far from the middle of a road. */
const MAX_HALF_WIDTH_M = 40;

export interface CrossSection {
  station: number;
  p: Vec;
  /** Unit vector to the left of travel. */
  normal: Vec;
  /** Distances from the centreline to the nearest edge on each side, or null when there is none. */
  left: number | null;
  right: number | null;
}

/** Around a vertex the direction turns over this distance on each side, and not all at once. */
const VERTEX_BLEND_M = 1;

/** Direction to the left of travel. Exact on arcs and at smooth joints, and blended past the vertices of a drawn curve. */
export function normalAt(path: Path, station: number): Vec {
  const { el: index, t } = paramAt(path, paramOfStation(path, station)), el = path.els[index];
  const own = tangentAt(el, t);
  if (el.kind === 'arc') return perp(own);
  const size = elementLength(el), fromStart = t * size, fromEnd = size - fromStart;
  const atStart = fromStart < fromEnd, gap = Math.min(fromStart, fromEnd), blend = Math.min(VERTEX_BLEND_M, size / 2);
  const neighbour = path.els[atStart ? index - 1 : index + 1];
  if (!neighbour || gap >= blend) return perp(own);
  const atVertex = unit(add(own, tangentAt(neighbour, atStart ? 1 : 0))) ?? own;
  return perp(unit(lerp(atVertex, own, gap / blend)) ?? own);
}

/** Measure square to the centreline at one station. */
export function crossSection(centre: Path, station: number, edges: readonly Path[]): CrossSection {
  const p = pointOnPath(centre, paramOfStation(centre, station)), normal = normalAt(centre, station);
  const reach = (sign: 1 | -1) => {
    const ray = line(node(p), node(add(p, mul(normal, sign * MAX_HALF_WIDTH_M)))), box = elementBox(ray);
    let best: number | null = null;
    for (const edge of edges) for (const el of edge.els) {
      if (!boxesTouch(box, elementBox(el))) continue;
      for (const hit of crossings(ray, el)) {
        const size = dist(p, hit.p);
        if (best === null || size < best) best = size;
      }
    }
    return best;
  };
  return { station, p, normal, left: reach(1), right: reach(-1) };
}

export const widthOf = ({ left, right }: CrossSection) => left === null || right === null ? null : left + right;

/** Sharper than this, a line square to the road does not measure its width. */
const SHARP_BEND = 4 * Math.PI / 180;

/** True where the centreline bends so close by that the cross-section cuts the corner instead of the width. */
export function atBend(centre: Path, { station, left, right }: CrossSection): boolean {
  let along = 0;
  return centre.els.some((el, i) => {
    const next = centre.els[i + 1];
    along += elementLength(el);
    if (!next) return false;
    const turn = Math.acos(Math.max(-1, Math.min(1, dot(tangentAt(el, 1), tangentAt(next, 0)))));
    return turn > SHARP_BEND && Math.abs(station - along) < VERTEX_BLEND_M + Math.max(left ?? 0, right ?? 0) * Math.tan(turn / 2);
  });
}

/** A field width counts for a centreline no further away than this. */
const FIELD_WIDTH_REACH_M = 30;
/** Parts of one centreline are cut at junctions. Further apart than this they are separate roads. */
const CHAIN_GAP_M = 40;

interface Place { chain: number; offset: number; reversed: boolean }

/** Put the parts of a centreline back in order along the road, so a width on one part also counts for the next. */
function placesAlongRoad(centres: readonly Path[]): Map<Path, Place> {
  const places = new Map<Path, Place>(), waiting = centres.filter(({ els }) => els.length);
  const tips = (path: Path): [Vec, Vec] => [path.els[0].a.p, path.els[path.els.length - 1].b.p];
  for (let chain = 0; waiting.length; chain++) {
    const first = waiting.shift()!;
    places.set(first, { chain, offset: 0, reversed: false });
    let low = 0, high = pathLength(first), [start, end] = tips(first);
    while (waiting.length) {
      const options = waiting.flatMap((path, index) => tips(path).flatMap((p, tip) => [
        { gap: dist(p, end), atEnd: true, far: tip === 1, index }, { gap: dist(p, start), atEnd: false, far: tip === 1, index },
      ]));
      const best = options.reduce((a, b) => b.gap < a.gap ? b : a);
      if (best.gap > CHAIN_GAP_M) break;
      const [path] = waiting.splice(best.index, 1), length = pathLength(path), other = tips(path)[best.far ? 0 : 1];
      if (best.atEnd) {
        places.set(path, { chain, offset: high + best.gap, reversed: best.far });
        high += best.gap + length;
        end = other;
      } else {
        places.set(path, { chain, offset: low - best.gap - length, reversed: !best.far });
        low -= best.gap + length;
        start = other;
      }
    }
  }
  return places;
}

/**
 * Verified widths of one road. Between two field measurements the width changes evenly, as the survey step draws it,
 * also when the measurements are on different parts of the centreline.
 */
export function widthProfile(centres: readonly Path[], widths: readonly { widthM: number; at?: Vec }[]): (centre: Path, station: number) => number | null {
  const places = placesAlongRoad(centres), measured = new Map<number, { station: number; widthM: number }[]>();
  const along = (centre: Path, station: number) => {
    const { offset, reversed } = places.get(centre)!;
    return offset + (reversed ? pathLength(centre) - station : station);
  };
  for (const { at, widthM } of widths) {
    if (!at) continue;
    const near = [...places.keys()].flatMap(centre => {
      const hit = closestOnPath(centre, at);
      return hit && hit.distance < FIELD_WIDTH_REACH_M ? [{ centre, hit }] : [];
    }).sort((a, b) => a.hit.distance - b.hit.distance)[0];
    if (!near) continue;
    const { chain } = places.get(near.centre)!;
    measured.set(chain, [...measured.get(chain) ?? [], { station: along(near.centre, stationOf(near.centre, near.hit.param)), widthM }]);
  }
  for (const list of measured.values()) list.sort((a, b) => a.station - b.station);
  const whole = widths.find(({ at }) => !at)?.widthM ?? null;
  return (centre, at) => {
    const list = measured.get(places.get(centre)?.chain ?? -1);
    if (!list) return whole;
    const station = along(centre, at), after = list.find(item => item.station >= station), before = list.filter(item => item.station <= station).at(-1);
    if (!after || !before) return (after ?? before)!.widthM;
    const span = after.station - before.station;
    return span < 1e-6 ? before.widthM : before.widthM + (after.widthM - before.widthM) * (station - before.station) / span;
  };
}

export interface PairShift {
  /** Stations along the centreline between which the whole movement applies. */
  from: number;
  to: number;
  /** Length over which the movement fades out at each end. Zero stops abruptly. */
  taper: number;
  /** Metres to the left of travel. */
  offset: number;
}

const TAPER_STEPS = 4;

/** Share of the movement at a station: one inside the range, easing to zero over the taper. */
export function shiftShare(station: number, { from, to, taper }: PairShift): number {
  const outside = Math.max(from - station, station - to, 0);
  if (!outside) return 1;
  return outside >= taper ? 0 : (1 + Math.cos(Math.PI * outside / taper)) / 2;
}


/** Add vertices to a line where the movement starts, ends and fades, so a long straight line can bend there. */
function withStations(path: Path, centre: Path, shift: PairShift): Path {
  const total = pathLength(centre), stations: number[] = [];
  for (let i = 0; i <= TAPER_STEPS; i++) {
    const step = shift.taper * i / TAPER_STEPS;
    stations.push(shift.from - step, shift.to + step);
  }
  let next = path;
  for (const station of new Set(stations)) {
    if (station <= 0.01 || station >= total - 0.01) continue;
    const p = pointOnPath(centre, paramOfStation(centre, station)), normal = mul(normalAt(centre, station), MAX_HALF_WIDTH_M);
    const ray = line(node(sub(p, normal)), node(add(p, normal)));
    let nearest: { param: number; gap: number } | null = null;
    next.els.forEach((el, i) => crossings(ray, el).forEach(hit => {
      const gap = dist(hit.p, p);
      if (!nearest || gap < nearest.gap) nearest = { param: i + Math.max(0, Math.min(1, hit.tb)), gap };
    }));
    if (nearest) next = insertNode(next, (nearest as { param: number }).param);
  }
  return next;
}

/**
 * Move a road's edges and centreline sideways together. Each vertex moves square to the centreline at its own station,
 * so the distance between the edges stays the same, also in curves. Vertices outside the range do not change.
 */
export function shiftTogether(centre: Path, paths: readonly Path[], shift: PairShift): Path[] {
  const place = (p: Vec) => {
    const hit = closestOnPath(centre, p)!;
    return hit.distance > MAX_HALF_WIDTH_M ? null : stationOf(centre, hit.param);
  };
  const moved = (p: Vec): Vec => {
    const station = place(p), share = station === null ? 0 : shiftShare(station, shift);
    return share ? add(p, mul(normalAt(centre, station!), shift.offset * share)) : p;
  };
  return paths.map(path => {
    const source = withStations(path, centre, shift);
    const nodes = new Map<Node, Node>();
    for (const n of pathNodes(source)) {
      const p = moved(n.p);
      nodes.set(n, p === n.p ? n : node(p));
    }
    const of = (n: Node) => nodes.get(n) ?? n;
    const els = source.els.flatMap((el): Element[] => {
      const a = of(el.a), b = of(el.b);
      if (el.kind === 'line') return a === el.a && b === el.b ? [el] : [line(a, b)];
      const middle = pointAt(el, 0.5), bent = arcThrough(a, moved(middle), b);
      if (a === el.a && b === el.b && dist(moved(middle), middle) === 0) return [el];
      // An arc stays an arc when the whole of it moves the same way. Otherwise follow it with short pieces.
      const follows = [0.25, 0.75].every(t => Math.abs(closestOnPath({ els: [bent], closed: false }, moved(pointAt(el, t)))!.distance) < 0.003);
      if (follows) return [bent];
      const steps = Math.max(4, Math.ceil(Math.abs(el.sweep) / (4 * Math.PI / 180)));
      const chain = Array.from({ length: steps - 1 }, (_, i) => node(moved(pointAt(el, (i + 1) / steps))));
      return [a, ...chain, b].slice(1).map((n, i) => line(i ? chain[i - 1] : a, n));
    });
    return { closed: source.closed, els };
  });
}

/** Positions along a centreline, no further apart than `step`, limited to where `inside` is true. */
export function stationsAlong(centre: Path, step: number, inside: (p: Vec) => boolean, limit = 400): number[] {
  const total = pathLength(centre), count = Math.max(1, Math.min(limit * 10, Math.ceil(total / step)));
  const stations: number[] = [];
  for (let i = 0; i <= count && stations.length < limit; i++) {
    const station = total * i / count;
    if (inside(pointOnPath(centre, paramOfStation(centre, station)))) stations.push(station);
  }
  return stations;
}

/** Midpoint of the two edges at a cross-section, where the centreline should be. */
export function middleOf({ p, normal, left, right }: CrossSection): Vec | null {
  return left === null || right === null ? null : lerp(add(p, mul(normal, left)), add(p, mul(normal, -right)), 0.5);
}
