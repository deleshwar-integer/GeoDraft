import type { LngLat } from '../../../shared/types/geo';
import { insideArea, segmentsCross } from '../../../shared/lib/area';
import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { SectionArea } from '../../../../shared/sections/section-api';

// Cutting happens in metres around the area. Corners keep their exact coordinates, and only the points where a cut
// meets an outline are new. Two parts that share a cut have the very same points there.

interface Corner { at: Point2; geo: LngLat }
type Ring = Corner[];

/** Where the cut goes through an outline. */
interface Crossing extends Corner {
  /** How far along the cut, in segments. */
  along: number;
  /** The outline's edge, and how far along it. */
  edge: number;
  part: number;
  /** The other end of the piece of the cut that lies in the outline. */
  other: Crossing | null;
}

/** Pieces smaller than this are left over from rounding. */
const SMALLEST_M2 = 0.01;

const cross = ([ax, ay]: Point2, [bx, by]: Point2, [px, py]: Point2) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
const between = (a: number, b: number, t: number) => a + (b - a) * t;

function signedArea(points: readonly Point2[]) {
  let twice = 0;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) twice += points[j][0] * points[i][1] - points[i][0] * points[j][1];
  return twice / 2;
}
const areaOf = (rings: readonly Ring[]) => rings.reduce((total, ring) => total + Math.abs(signedArea(ring.map(corner => corner.at))), 0);

/** The outlines in metres, counter-clockwise, without a repeated last corner. */
function readArea(area: SectionArea) {
  const frame = localFrame(area[0][0]);
  const rings = area.map(points => {
    const ring = points.map((geo): Corner => ({ at: frame.toLocal(geo), geo })).filter(({ at }, i, all) => i === 0 || at[0] !== all[i - 1].at[0] || at[1] !== all[i - 1].at[1]);
    const [first, last] = [ring[0], ring[ring.length - 1]];
    if (ring.length > 1 && first.at[0] === last.at[0] && first.at[1] === last.at[1]) ring.pop();
    return signedArea(ring.map(corner => corner.at)) < 0 ? ring.reverse() : ring;
  });
  return { frame, rings };
}
const writeArea = (rings: readonly Ring[]): SectionArea => rings.map(ring => ring.map(corner => corner.geo));

/** A corner exactly on the cut counts as left of it, for both edges that meet there. So the cut always goes in as often as it goes out. */
function crossingsOf(ring: Ring, cut: Ring): Crossing[] {
  const found: Crossing[] = [];
  for (let s = 0; s + 1 < cut.length; s++) {
    const p = cut[s].at, q = cut[s + 1].at;
    ring.forEach((a, edge) => {
      const b = ring[(edge + 1) % ring.length], ca = cross(p, q, a.at), cb = cross(p, q, b.at);
      if (ca >= 0 === cb >= 0) return;
      const part = ca / (ca - cb), at: Point2 = [between(a.at[0], b.at[0], part), between(a.at[1], b.at[1], part)];
      const [dx, dy] = [q[0] - p[0], q[1] - p[1]], t = ((at[0] - p[0]) * dx + (at[1] - p[1]) * dy) / (dx * dx + dy * dy);
      if (t < 0 || t >= 1) return;
      const geo: LngLat = part === 0 ? a.geo : part === 1 ? b.geo : [between(a.geo[0], b.geo[0], part), between(a.geo[1], b.geo[1], part)];
      found.push({ at, geo, along: s + t, edge, part, other: null });
    });
  }
  return found.sort((a, b) => a.along - b.along);
}

/** The parts of one outline left and right of a cut that starts and ends outside it. Null when the cut does not go through. */
function cutRing(ring: Ring, cut: Ring): { left: Ring[]; right: Ring[] } | null {
  const crossings = crossingsOf(ring, cut);
  if (!crossings.length || crossings.length % 2) return null;
  // The cut goes in at one crossing and out at the next.
  for (let i = 0; i < crossings.length; i += 2) [crossings[i].other, crossings[i + 1].other] = [crossings[i + 1], crossings[i]];
  const around = [...crossings].sort((a, b) => a.edge - b.edge || a.part - b.part);
  const next = new Map(around.map((crossing, i) => [crossing, around[(i + 1) % around.length]]));
  const left: Ring[] = [], right: Ring[] = [], seen = new Set<Crossing>();
  for (const start of around) {
    if (seen.has(start)) continue;
    const piece: Ring = [];
    let forward = true, here = start;
    do {
      seen.add(here);
      // Along the outline to the next crossing, then along the cut to its other end.
      const end = next.get(here)!;
      piece.push(here);
      const steps = (end.edge - here.edge + ring.length) % ring.length || (end.edge === here.edge && end.part < here.part ? ring.length : 0);
      for (let k = 1; k <= steps; k++) piece.push(ring[(here.edge + k) % ring.length]);
      piece.push(end);
      const other = end.other!;
      forward = other.along > end.along;
      const inner = cut.filter((_, k) => k > Math.min(end.along, other.along) && k < Math.max(end.along, other.along));
      piece.push(...(forward ? inner : inner.reverse()));
      here = other;
    } while (here !== start);
    const clean = piece.map(({ at, geo }) => ({ at, geo })).filter(({ geo }, i, all) => String(geo) !== String(all[(i || all.length) - 1].geo));
    if (clean.length >= 3 && Math.abs(signedArea(clean.map(corner => corner.at))) > SMALLEST_M2) (forward ? left : right).push(clean);
  }
  return left.length && right.length ? { left, right } : null;
}

/** The part of the area left of a straight line, in square metres. */
function areaLeftOf(rings: readonly Ring[], p: Point2, q: Point2) {
  let total = 0;
  for (const ring of rings) {
    const kept: Point2[] = [];
    ring.forEach(({ at: a }, i) => {
      const b = ring[(i + 1) % ring.length].at, ca = cross(p, q, a), cb = cross(p, q, b);
      if (ca >= 0) kept.push(a);
      if (ca >= 0 !== cb >= 0) kept.push([between(a[0], b[0], ca / (ca - cb)), between(a[1], b[1], ca / (ca - cb))]);
    });
    total += Math.abs(signedArea(kept));
  }
  return total;
}

/** The direction of the narrowest box around the area, so that parts of a turned rectangle are rectangles too. */
function directionOf(points: readonly Point2[]): Point2 {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (list: readonly Point2[]) => list.reduce<Point2[]>((hull, point) => {
    while (hull.length > 1 && cross(hull[hull.length - 2], hull[hull.length - 1], point) <= 0) hull.pop();
    return [...hull, point];
  }, []);
  const hull = [...half(sorted).slice(0, -1), ...half([...sorted].reverse()).slice(0, -1)];
  let best: Point2 = [1, 0], smallest = Infinity;
  hull.forEach((a, i) => {
    const b = hull[(i + 1) % hull.length], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!length) return;
    const u: Point2 = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    const size = extent(hull, u).size * extent(hull, [-u[1], u[0]]).size;
    // A box that is only smaller by rounding must not turn the parts.
    if (size < smallest * (1 - 1e-9)) [best, smallest] = [u, size];
  });
  return best;
}
function extent(points: readonly Point2[], [ux, uy]: Point2) {
  let low = Infinity, high = -Infinity;
  for (const [x, y] of points) { const v = x * ux + y * uy; low = Math.min(low, v); high = Math.max(high, v); }
  return { low, high, size: high - low };
}

/** Divide an area into parts of the same size with straight cuts. An area with a bay can get a part of more than one piece. */
export function divideArea(area: SectionArea, count: number): SectionArea[] {
  const { rings } = readArea(area), all = rings.flat().map(corner => corner.at);
  const along = directionOf(all), axes: Point2[] = [along, [-along[1], along[0]]].map(([x, y]): Point2 => {
    // West to east, or north to south when that is the longer way. The first part is then the one a reader looks at first.
    const flip = Math.abs(x) >= Math.abs(y) ? x < 0 : y > 0;
    return flip ? [-x, -y] : [x, y];
  });
  const divide = (part: Ring[], parts: number): Ring[][] => {
    if (parts === 1) return [part];
    const points = part.flat().map(corner => corner.at), [u] = [...axes].sort((a, b) => extent(points, b).size - extent(points, a).size);
    const { low, high, size } = extent(points, u), v: Point2 = [-u[1], u[0]], sideways = extent(points, v);
    const first = Math.floor(parts / 2), goal = areaOf(part) * first / parts;
    // Going this way, what is before the cut is on its left.
    const line = (offset: number): [Point2, Point2] => [sideways.low - size, sideways.high + size].map((t): Point2 => [u[0] * offset + v[0] * t, u[1] * offset + v[1] * t]) as [Point2, Point2];
    let [from, to] = [low, high];
    for (let i = 0; i < 60; i++) {
      const middle = (from + to) / 2;
      if (areaLeftOf(part, ...line(middle)) < goal) from = middle; else to = middle;
    }
    const cut = line((from + to) / 2).map((at): Corner => ({ at, geo: [0, 0] })), before: Ring[] = [], after: Ring[] = [];
    for (const ring of part) {
      const pieces = cutRing(ring, cut);
      if (pieces) { before.push(...pieces.left); after.push(...pieces.right); }
      else (areaLeftOf([ring], cut[0].at, cut[1].at) > areaOf([ring]) / 2 ? before : after).push(ring);
    }
    return [...divide(before, first), ...divide(after, parts - first)];
  };
  return divide(rings, count).map(writeArea);
}

/** Whether a drawn line crosses itself, or a closed one its own outline. */
export function crossesItself(points: readonly LngLat[], closed: boolean): boolean {
  const last = closed ? points.length : points.length - 1;
  for (let i = 0; i < last; i++) {
    for (let k = i + 2; k < last; k++) {
      if (closed && i === 0 && k === last - 1) continue;
      if (segmentsCross(points[i], points[(i + 1) % points.length], points[k], points[(k + 1) % points.length])) return true;
    }
  }
  return false;
}

/** The two sides of an area along a drawn line. An end that is inside goes straight on until it is out. Null when the line does not go through. */
export function splitArea(area: SectionArea, line: readonly LngLat[]): [SectionArea, SectionArea] | null {
  const path = line.filter((point, i) => i === 0 || point[0] !== line[i - 1][0] || point[1] !== line[i - 1][1]);
  if (path.length < 2) return null;
  const { frame, rings } = readArea(area), cut = path.map((geo): Corner => ({ at: frame.toLocal(geo), geo }));
  const all = rings.flat().map(corner => corner.at), reach = extent(all, [1, 0]).size + extent(all, [0, 1]).size, flat = rings.map(ring => ring.map(corner => corner.at));
  const beyond = (end: Corner, from: Corner): Corner => {
    const [dx, dy] = [end.at[0] - from.at[0], end.at[1] - from.at[1]], scale = reach / Math.hypot(dx, dy), at: Point2 = [end.at[0] + dx * scale, end.at[1] + dy * scale];
    return { at, geo: frame.toLngLat(...at) };
  };
  if (insideArea(flat, cut[0].at)) cut.unshift(beyond(cut[0], cut[1]));
  if (insideArea(flat, cut[cut.length - 1].at)) cut.push(beyond(cut[cut.length - 1], cut[cut.length - 2]));
  if (crossesItself(cut.map(corner => corner.geo), false)) return null;
  const left: Ring[] = [], right: Ring[] = [], whole: Ring[] = [];
  for (const ring of rings) {
    const pieces = cutRing(ring, cut);
    if (pieces) { left.push(...pieces.left); right.push(...pieces.right); } else whole.push(ring);
  }
  // Pieces that the line does not reach stay with the first side.
  return left.length && right.length ? [writeArea([...left, ...whole]), writeArea(right)] : null;
}
