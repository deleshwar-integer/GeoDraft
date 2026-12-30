import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { addLine, removeLines, setLinePoints } from './document-ops';
import { cross, dot, norm, sub, trimOffsetLoops } from './offset-geometry';
import type { BocSource } from './row-offset';
import type { EditorDocument } from './types';

const FT = 0.3048;
/** A ROW line further from its curb than this belongs to something else. */
const MAX_GAP = 20;
/** Where along an approach the ROW is looked for, in metres from the curve. A sharp ROW corner can lie beyond its start. */
const LOOK_AT = [0, 1, 2, 4, 8, 16, 32];
const PARALLEL = Math.cos(1.5 * Math.PI / 180);
/** Turns above this get an arc on the outside of the bend, because a pointed join would lie too far out. */
const POINTED_TURN = 3.5 * Math.PI / 180;
const ROUND_STEP = 2 * Math.PI / 180;
/** 0.01 ft. The gap is a measurement, so a ROW that misses it by more is refused, whatever its shape. */
const GAP_TOLERANCE = 0.01 * FT;

/** The ROW beside one straight approach, both running towards the curve. */
interface RowLeg {
  id: string;
  /** Signed distance at the start of the curve, positive to the left of the source path. */
  gap: number;
  /** Where the ROW stands square to the start of the curve. */
  foot: Point2;
  /** The ROW's own points before the foot. */
  kept: { xy: Point2; point: LngLat }[];
  /** The ROW's own points after the foot, which the new curve replaces. */
  replaced: LngLat[];
  /** Length of `replaced`. */
  past: number;
  /** Whether the ROW line is stored in the direction of the source path. */
  forward: boolean;
}

export interface RowMatch { side: 1 | -1; gapFt: number; ids: string[]; start: RowLeg | null; end: RowLeg | null }

type Rows = { id: string; points: LngLat[]; xy: Point2[] }[];

const at = (p: Point2, u: Point2, t: number): Point2 => [p[0] + u[0] * t, p[1] + u[1] * t];
const leftOf = (u: Point2): Point2 => [-u[1], u[0]];
function unit(a: Point2, b: Point2): Point2 {
  const d = sub(b, a), length = norm(d);
  return [d[0] / length, d[1] / length];
}
const withoutRepeats = (points: Point2[]) => points.filter((p, i) => !i || norm(sub(p, points[i - 1])) > 1e-7);
const pathLength = (points: Point2[]) => points.reduce((sum, p, i) => i ? sum + norm(sub(p, points[i - 1])) : 0, 0);

/** Whether a path crosses the way from `p` along `n` over the length of a gap. */
function crossesAhead(path: Point2[], p: Point2, n: Point2, gap: number) {
  for (let i = 1; i < path.length; i++) {
    const v = sub(path[i], path[i - 1]), w = sub(path[i - 1], p), across = cross(n, v);
    if (Math.abs(across) < 1e-10) continue;
    const share = cross(w, v) / across / gap, q = cross(w, n) / across;
    if (q >= 0 && q <= 1 && share > 0.02 && share < 0.98) return true;
  }
  return false;
}

/** Find the ROW of an approach that ends where the curve begins, and measure it there. */
function measureLeg(rows: Rows, curbs: Point2[][], leg: Point2[], side?: number): Omit<RowLeg, 'forward'> & { along: boolean } | null {
  if (leg.length < 2) return null;
  const hits: { row: Rows[number]; segment: number; gap: number; distance: number }[] = [];
  let walked = 0;
  for (let i = leg.length - 1; i > 0; i--) {
    const u = unit(leg[i], leg[i - 1]), length = norm(sub(leg[i], leg[i - 1])), n = leftOf([-u[0], -u[1]]);
    for (const distance of LOOK_AT) {
      if (distance < walked || distance >= walked + length) continue;
      const p = at(leg[i], u, distance - walked);
      for (const row of rows) for (let j = 1; j < row.xy.length; j++) {
        const v = sub(row.xy[j], row.xy[j - 1]), size = norm(v);
        if (size < 1 || Math.abs(dot(u, v)) / size < PARALLEL) continue;
        const from = sub(row.xy[j - 1], p), across = cross(n, v), gap = cross(from, v) / across, t = cross(from, n) / across;
        if (t < -1e-6 || t > 1 + 1e-6 || Math.abs(gap) < 0.01 || Math.abs(gap) > MAX_GAP || (side && gap * side < 0)) continue;
        // Behind another curb lies the ROW of the other side of a road.
        if (curbs.some(curb => crossesAhead(curb, p, n, gap))) continue;
        hits.push({ row, segment: j - 1, gap, distance });
      }
    }
    walked += length;
  }
  if (!hits.length) return null;
  const nearest = hits.reduce((a, b) => Math.abs(b.gap) < Math.abs(a.gap) ? b : a);
  const { row, segment } = hits.filter(hit => hit.row === nearest.row && hit.gap * nearest.gap > 0
    && Math.abs(hit.gap) < Math.abs(nearest.gap) * 1.1 + 0.1).reduce((a, b) => b.distance < a.distance ? b : a);

  const joint = leg.at(-1)!, u = unit(leg.at(-2)!, joint), n = leftOf(u);
  const v = sub(row.xy[segment + 1], row.xy[segment]);
  const gap = cross(sub(row.xy[segment], joint), v) / cross(n, v), foot = at(joint, n, gap);
  // The approach bends between the place that was measured and the curve.
  if (!Number.isFinite(gap) || gap * nearest.gap < 0 || Math.abs(gap - nearest.gap) > Math.abs(nearest.gap) * 0.25) return null;
  const along = dot(u, v) > 0;
  const own = row.xy.map((xy, i) => ({ xy, point: row.points[i] }));
  if (!along) own.reverse();
  const count = along ? segment + 1 : row.xy.length - 1 - segment;
  const rest = own.slice(count);
  // A line that stops short of the foot is lengthened to it.
  const ahead = rest.filter(({ xy }, i) => i > 0 || dot(sub(xy, foot), u) > 0);
  const kept = [...own.slice(0, count), ...rest.slice(0, rest.length - ahead.length)], replaced = rest.map(p => p.point);
  // A vertex that already stands at the foot, as after an earlier run, gives way to it. The line then ends there again.
  const last = kept.at(-1);
  if (last && norm(sub(last.xy, foot)) < (kept.length > 1 ? 0.02 : 1e-6)) {
    kept.pop();
    if (!replaced.includes(last.point)) replaced.unshift(last.point);
  }
  return { id: row.id, gap, foot, kept, replaced, past: pathLength([foot, ...ahead.map(p => p.xy)]), along };
}

/** ROW curves this tool drew for the same curb. They are replaced, never measured. */
const drawnFor = (doc: EditorDocument, sourceId: string) => doc.order.filter(id => {
  const { layer, properties } = doc.lines[id];
  return layer === 'plat_row_edges' && properties.boc_source_id === sourceId && Array.isArray(properties.row_approach_ids);
});

/** Parts of ROW lines beyond this curve that it cut off before. They count as part of their line again. */
const restsOf = (doc: EditorDocument, sourceId: string) => doc.order.filter(id => {
  const { layer, properties } = doc.lines[id];
  return layer === 'plat_row_edges' && properties.row_beyond_curve === sourceId;
});

const name = (p: LngLat) => p.join();

function withRests(doc: EditorDocument, points: LngLat[], rests: string[]): LngLat[] {
  for (const id of rests) {
    const rest = doc.lines[id].points;
    if (name(points.at(-1)!) === name(rest[0])) return [...points, ...rest.slice(1)];
    if (name(points[0]) === name(rest[0])) return [...rest.slice(1).reverse(), ...points];
  }
  return points;
}

/** Where the last stretch of a line, made shorter or longer, first meets a path. Its direction stays the same. */
function meet(before: Point2, tip: Point2, path: Point2[], reach: number): { segment: number; point: Point2 } | null {
  const d = sub(tip, before);
  let best: { segment: number; point: Point2 } | null = null, nearest = reach;
  for (let i = 1; i < path.length; i++) {
    const v = sub(path[i], path[i - 1]), w = sub(path[i - 1], before), across = cross(d, v);
    if (Math.abs(across) < 1e-10) continue;
    const t = cross(w, v) / across, q = cross(w, d) / across;
    if (t <= 1e-6 || q < 0 || q > 1) continue;
    const point = at(before, d, t), moved = norm(sub(point, tip));
    if (moved < nearest) { nearest = moved; best = { segment: i, point }; }
  }
  return best;
}

/** The ROW lines beside the two straight approaches of a curve. Each keeps its own measured gap. */
export function matchRowApproaches(doc: EditorDocument, source: BocSource): RowMatch | null {
  if (!source.curve || source.points.length > 2000) return null;
  const [first, last] = source.curve, frame = localFrame(source.points[first]), xy = source.points.map(frame.toLocal);
  const drawn = new Set(drawnFor(doc, source.id));
  const rests = restsOf(doc, source.id);
  const rows = doc.order.filter(id => doc.lines[id].layer === 'plat_row_edges' && !drawn.has(id) && !rests.includes(id))
    .map(id => {
      const points = withRests(doc, doc.lines[id].points, rests);
      return { id, points, xy: points.map(frame.toLocal) };
    });
  const { layer } = doc.lines[source.id];
  const curbs = doc.order.filter(id => doc.lines[id].layer === layer && layer !== 'plat_row_edges').map(id => doc.lines[id].points.map(frame.toLocal));
  const before = withoutRepeats(xy.slice(0, first + 1)), after = withoutRepeats(xy.slice(last).reverse());
  // The second approach is walked backwards, so its left is the path's right.
  let a = measureLeg(rows, curbs, before), b = measureLeg(rows, curbs, after);
  if (a && b && a.gap * b.gap > 0) {
    // One of them is the ROW across the road. The nearer one is right.
    if (Math.abs(a.gap) <= Math.abs(b.gap)) b = measureLeg(rows, curbs, after, -a.gap); else a = measureLeg(rows, curbs, before, -b.gap);
  }
  const start = a && { ...a, forward: a.along }, end = b && { ...b, gap: -b.gap, forward: !b.along };
  const known = start ?? end;
  if (!known) return null;
  return { side: known.gap > 0 ? 1 : -1, gapFt: Math.abs(known.gap) / FT, ids: [...new Set([start?.id, end?.id].filter(id => id !== undefined))], start, end };
}

/** A vertex moved out by the gap. An outside bend is rounded and an inside bend crosses itself, to be trimmed later. */
function offsetVertex(p: Point2, before: Point2, after: Point2, gap: number): Point2[] {
  const n0 = leftOf(before), n1 = leftOf(after), turn = Math.atan2(cross(before, after), dot(before, after));
  if (Math.abs(turn) <= POINTED_TURN) {
    const scale = gap / (1 + dot(n0, n1));
    return [[p[0] + (n0[0] + n1[0]) * scale, p[1] + (n0[1] + n1[1]) * scale]];
  }
  if (turn * gap > 0) return [at(p, n0, gap), at(p, n1, gap)];
  const steps = Math.ceil(Math.abs(turn) / ROUND_STEP), from = Math.atan2(n0[1], n0[0]);
  return Array.from({ length: steps + 1 }, (_, i) => at(p, [Math.cos(from + turn * i / steps), Math.sin(from + turn * i / steps)], gap));
}

function nearestOn(path: Point2[], p: Point2) {
  let distance = Infinity, point = path[0];
  for (let i = 1; i < path.length; i++) {
    const d = sub(path[i], path[i - 1]), size = dot(d, d);
    const q = size ? at(path[i - 1], d, Math.max(0, Math.min(1, dot(sub(p, path[i - 1]), d) / size))) : path[i];
    const away = norm(sub(p, q));
    if (away < distance) { distance = away; point = q; }
  }
  return { distance, point };
}

const nothing = {
  points: [] as LngLat[], core: [] as LngLat[], checks: [] as { from: LngLat; to: LngLat; gapFt: number }[],
  gapsFt: [0, 0] as [number, number], maxErrorFt: Infinity, blockedPoint: undefined as LngLat | undefined,
  legs: [] as { id: string; points: LngLat[] }[], rests: [] as { of: string; points: LngLat[] }[], moved: [] as { id: string; points: LngLat[] }[], removed: [] as string[], match: null as RowMatch | null,
};

/**
 * The ROW around a curve: the existing ROW lines up to it, joined by a path that keeps their distance to the curb.
 * A bend of the BOC that is tighter than the gap leaves a point in the ROW. Rounding it would change the gap.
 * Where the two approaches have different gaps, the gap changes smoothly along the curve.
 */
export function rowAroundCurve(doc: EditorDocument, source: BocSource, match: RowMatch) {
  const fail = (error: string, blockedPoint?: LngLat) => ({ ...nothing, error, blockedPoint });
  const { start, end } = match, [first, last] = source.curve!;
  const frame = localFrame(source.points[first]), all = source.points.map(frame.toLocal);
  const gapStart = (start ?? end)!.gap, gapEnd = (end ?? start)!.gap;

  const curve = withoutRepeats(all.slice(first, last + 1));
  if (curve.length < 2) return fail('This BOC curve has no length. Draw it again.');
  const lengths = curve.map((_, i) => i ? norm(sub(curve[i], curve[i - 1])) : 0), total = lengths.reduce((a, b) => a + b);
  const before = withoutRepeats(all.slice(0, first + 1)), after = withoutRepeats(all.slice(last));
  let walked = 0;
  const offset = curve.flatMap((p, i) => {
    walked += lengths[i];
    const t = walked / total, gap = gapStart + (gapEnd - gapStart) * t * t * (3 - 2 * t);
    const arriving = i ? unit(curve[i - 1], p) : before.length > 1 ? unit(before.at(-2)!, p) : unit(p, curve[1]);
    const leaving = i < curve.length - 1 ? unit(p, curve[i + 1]) : after.length > 1 ? unit(p, after[1]) : arriving;
    return offsetVertex(p, arriving, leaving, gap);
  });
  if (start) offset[0] = start.foot;
  if (end) offset[offset.length - 1] = end.foot;

  const same = !!start && !!end && start.id === end.id;
  if (start && end && same && (start.forward !== end.forward || start.kept.length + end.kept.length > withRests(doc, doc.lines[start.id].points, restsOf(doc, source.id)).length))
    return fail(`${start.id} does not follow this curve. Split it beside the curve, then try again.`);
  // A line that goes on far past the corner serves something else there too. That part is kept as a line of its own.
  const goesOn = (leg: RowLeg | null): leg is RowLeg => !!leg && !same && leg.past > total + 2 * Math.abs(leg.gap) + 5;

  const originals = new Map<Point2, LngLat>([...start?.kept ?? [], ...end?.kept ?? []].map(({ xy, point }) => [xy, point]));
  const curb = withoutRepeats(all);
  const path = trimOffsetLoops([...(start?.kept ?? []).map(p => p.xy), ...offset, ...(end?.kept ?? []).map(p => p.xy).reverse()]);
  const from = path.findIndex(p => !originals.has(p));
  let to = path.length - 1;
  while (to > from && originals.has(path[to])) to--;
  const core = withoutRepeats(path.slice(from, to + 1));
  if (from < 0 || path.slice(from, to).some(p => originals.has(p))) return fail('The ROW lines cross each other beside this curve. Check them first.');

  // The curve can leave its ROW line exactly at the line's last own vertex. That vertex then begins the curve.
  const leavesAt = (leg: RowLeg | null, vertex: Point2 | undefined, next: Point2) => {
    if (!leg || !vertex) return false;
    const d = sub(leg.foot, vertex), length = norm(d);
    return length > 1e-6 && Math.abs(cross(d, sub(next, vertex))) / length > 0.001;
  };
  if (leavesAt(start, path[from - 1], core[0])) core.unshift(path[from - 1]);
  if (leavesAt(end, path[to + 1], core.at(-1)!)) core.push(path[to + 1]);

  // What counts is how far each ROW point is from the curb, not from one chosen point of it.
  const lowest = Math.min(Math.abs(gapStart), Math.abs(gapEnd)), highest = Math.max(Math.abs(gapStart), Math.abs(gapEnd));
  const tolerance = highest - lowest < GAP_TOLERANCE ? GAP_TOLERANCE : Math.max(GAP_TOLERANCE, highest * 0.02);
  let worst = 0, blocked: Point2 | undefined;
  const checks = core.flatMap((p, i) => {
    const samples = i ? [at(core[i - 1], sub(p, core[i - 1]), 0.5), p] : [p];
    return samples.map(sample => {
      const { distance, point } = nearestOn(curb, sample), error = Math.max(lowest - distance, distance - highest, 0);
      if (error > worst) { worst = error; blocked = sample; }
      return { from: frame.toLngLat(...point), to: frame.toLngLat(...sample), gapFt: distance / FT };
    });
  });
  if (worst > tolerance) return fail(`The ROW cannot stay ${(lowest / FT).toFixed(2)} ft from this BOC at the marked place. Check the BOC shape there.`, blocked && frame.toLngLat(...blocked));

  const left = new Set(path), keptOf = (leg: RowLeg | null) => {
    const own = (leg?.kept ?? []).filter(({ xy }) => left.has(xy));
    // The place where the curve began the last time this ROW was made is not a second vertex beside the new one.
    if (own.length > 1 && [core[0], core.at(-1)!].some(p => norm(sub(p, own.at(-1)!.xy)) < 0.02)) own.pop();
    return own.map(p => p.point);
  };
  const head = keptOf(start), tail = keptOf(end).reverse(), stays = new Set([...head, ...tail].map(name));
  /** The points of a leg's line that the curve leaves behind, from the curve outwards. */
  const behind = (leg: RowLeg) => {
    const own = new Set(leg.kept.map(p => name(p.point)));
    return [...leg.kept.map(p => p.point), ...leg.replaced.filter(p => !own.has(name(p)))].filter(p => !stays.has(name(p)));
  };

  // An old curve between the two lines goes with the corner it belonged to. Any other line that met the corner is
  // shortened or lengthened to the new curve, along its own direction.
  const dropped = [start, end].filter(leg => leg !== null && !goesOn(leg)) as RowLeg[];
  const ends = new Set(dropped.flatMap(leg => leg.replaced.length ? [name(leg.replaced.at(-1)!)] : []));
  const gone = new Set(dropped.flatMap(behind).map(name));
  const removed = [...drawnFor(doc, source.id), ...restsOf(doc, source.id)], moved: { id: string; points: LngLat[] }[] = [];
  const corePoints = core.map(p => frame.toLngLat(...p));
  for (const id of doc.order) {
    const { layer, points: other } = doc.lines[id];
    if (layer !== 'plat_row_edges' || match.ids.includes(id) || removed.includes(id)) continue;
    const tips = [name(other[0]), name(other.at(-1)!)];
    if (!same && tips[0] !== tips[1] && tips.every(tip => ends.has(tip))) { removed.push(id); continue; }
    if (!tips.some(tip => gone.has(tip))) continue;
    const next = [...other];
    for (const [tip, inner] of [[0, 1], [other.length - 1, other.length - 2]]) {
      if (!gone.has(name(other[tip]))) continue;
      const xy = frame.toLocal(other[tip]), close = core.findIndex(p => norm(sub(p, xy)) < 0.03);
      if (close >= 0) { next[tip] = corePoints[close]; continue; }
      const joint = meet(frame.toLocal(other[inner]), xy, core, total + 2 * highest);
      if (!joint) return fail(`${id} is also joined to this ROW corner and does not reach the new curve. Move or remove it first.`, other[tip]);
      const point = frame.toLngLat(...joint.point);
      // Both lines get the same point, so they stay joined.
      core.splice(joint.segment, 0, joint.point);
      corePoints.splice(joint.segment, 0, point);
      next[tip] = point;
    }
    moved.push({ id, points: next });
  }

  const points = [...head, ...corePoints, ...tail];
  const directed = (leg: RowLeg, list: LngLat[]) => leg.forward ? list : [...list].reverse();
  const legs = same && start ? [{ id: start.id, points: directed(start, points) }] : [
    ...start ? [{ id: start.id, points: directed(start, [...head, corePoints[0]]) }] : [],
    ...end ? [{ id: end.id, points: directed(end, [corePoints.at(-1)!, ...tail]) }] : [],
  ];
  const rests = [...goesOn(start) ? [{ of: start.id, points: [corePoints[0], ...behind(start)] }] : [],
    ...goesOn(end) ? [{ of: end.id, points: [corePoints.at(-1)!, ...behind(end)] }] : []];
  return { ...nothing, error: '', points, core: corePoints, checks, legs, rests, moved, removed, match, maxErrorFt: worst / FT,
    gapsFt: [Math.abs(gapStart) / FT, Math.abs(gapEnd) / FT] as [number, number] };
}

/** Trim the existing ROW lines to the curve and add the curve between them, as Corner fit does for the BOC. */
export function applyRowAroundCurve(doc: EditorDocument, sourceId: string, fit: ReturnType<typeof rowAroundCurve>) {
  const { legs, core, match } = fit;
  if (fit.error || !match) return null;
  let next = removeLines(doc, fit.removed);
  for (const { id, points } of [...legs, ...fit.moved]) next = setLinePoints(next, id, points);
  for (const { of, points } of fit.rests) {
    const { id: _id, ...line } = doc.lines[of];
    next = addLine(next, { ...line, points, properties: { ...line.properties, row_beyond_curve: sourceId } }).doc;
  }
  // One line runs all the way round, or the gap leaves a sharp corner where the two lines simply meet.
  if (core.length < 2 || (match.ids.length === 1 && match.start && match.end)) return { doc: next, id: legs[0].id };
  return addLine(next, { layer: 'plat_row_edges', points: core, manual: true, properties: {
    source: 'boc_row_offset', boc_source_id: sourceId, row_approach_ids: match.ids, measurement_basis: 'existing-row',
    offset_ft: fit.gapsFt[0], offset_end_ft: fit.gapsFt[1], offset_side: match.side, offset_max_error_ft: fit.maxErrorFt, offset_check_count: fit.checks.length,
  } });
}
