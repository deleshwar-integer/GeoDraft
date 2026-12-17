import { lockedNodes, pathBox, unionBox, type Drawing, type Entity } from '../drawing';
import { boxesTouch, line, node, SAME_POINT_M, tangentAt, type Box, type Node } from '../geometry/element';
import { closestOnPath, pathLength, pathNodes, type Path } from '../geometry/path';
import { add, cross, dist, mul, sub, type Vec } from '../geometry/vec';
import { isCorner } from '../ops/fillet';
import { atBend, crossSection, edgeKind, normalKey, roadKey, roadOf, stationsAlong, widthOf, widthProfile, type VerifiedWidth } from '../ops/roads';
import { changedLines, type ChangedLine, type EditPlan } from './plan';

/** Width of one road at the place where an edit changes it most. */
export interface WidthChange {
  road: string;
  kind: string;
  beforeM: number;
  afterM: number;
  verifiedM: number | null;
  at: Vec;
}

/** What an edit does to the drawing, in numbers the engineer can check before accepting it. */
export interface Impact {
  linesChanged: number;
  linesAdded: number;
  linesRemoved: number;
  verticesChanged: number;
  maxDisplacementM: number;
  lengthBeforeM: number;
  lengthAfterM: number;
  widths: WidthChange[];
  locksTotal: number;
  locksKept: number;
  /** Line ends that touch another line. */
  jointsBefore: number;
  jointsAfter: number;
  /** Vertices where the line turns sharply. */
  cornersBefore: number;
  cornersAfter: number;
}

export const samePlace = (a: Node, b: Node) => a === b || (a.ll && b.ll ? a.ll[0] === b.ll[0] && a.ll[1] === b.ll[1] : dist(a.p, b.p) <= SAME_POINT_M / 100);

/** Ends are carried on this far to compare lines sideways. */
const END_REACH_M = 50;

/** Vertices of `a` that are not in `b`. */
export function missingNodes(a: Path, b: Path): Node[] {
  const inB = pathNodes(b), objects = new Set(inB), keys = new Set(inB.flatMap(n => n.ll ? [n.ll.join()] : []));
  return pathNodes(a).filter(n => !objects.has(n) && !(n.ll && keys.has(n.ll.join())) && !inB.some(other => samePlace(n, other)));
}

/** The line with both ends carried on straight, so that trimming or extending it is no sideways move. */
function carriedOn(path: Path): Path {
  if (path.closed || !path.els.length) return path;
  const first = path.els[0], last = path.els[path.els.length - 1];
  return { closed: false, els: [
    line(node(add(first.a.p, mul(tangentAt(first, 0), -END_REACH_M))), first.a), ...path.els, line(last.b, node(add(last.b.p, mul(tangentAt(last, 1), END_REACH_M)))),
  ] };
}

/** How far the line moved sideways. Vertex by vertex when the count is the same, else by distance to the other line. */
export function displacement(before: Path, after: Path): number {
  const a = pathNodes(before), b = pathNodes(after), open = !before.closed && before.els.length > 0;
  const apart = a.length === b.length ? Math.max(0, ...a.map((n, i) => {
    const step = sub(b[i].p, n.p), end = open && (i === 0 || i === a.length - 1);
    return end ? Math.abs(cross(step, tangentAt(before.els[i ? before.els.length - 1 : 0], i ? 1 : 0))) : Math.hypot(...step);
  })) : Infinity;
  const gap = (nodes: Node[], path: Path) => {
    const line = carriedOn(path);
    return Math.max(0, ...nodes.map(n => closestOnPath(line, n.p)?.distance ?? 0));
  };
  return Math.min(apart, Math.max(gap(missingNodes(before, after), after), gap(missingNodes(after, before), before)));
}

/** Ends of a line that touch any other line, after taking the edit into account. */
export function joinedEnds(drawing: Drawing, path: Path, self: string | undefined, current: ReadonlyMap<string, Path | null>, added: readonly Path[]): Vec[] {
  if (path.closed || !path.els.length) return [];
  const reach = SAME_POINT_M * 10;
  return [path.els[0].a.p, path.els[path.els.length - 1].b.p].filter(p => {
    const box: Box = { minX: p[0] - reach, minY: p[1] - reach, maxX: p[0] + reach, maxY: p[1] + reach };
    const touches = (other: Path) => other !== path && boxesTouch(pathBox(other), box) && (closestOnPath(other, p)?.distance ?? Infinity) <= reach;
    if (added.some(touches)) return true;
    for (const other of current.values()) if (other && touches(other)) return true;
    return drawing.entitiesIn(box).some(entity => entity.id !== self && !current.has(entity.id) && touches(entity.path));
  });
}

const cornerCount = (path: Path) => path.els.reduce((total, _, i) => total + Number(isCorner(path, i)), 0);

const WIDTH_STEP_M = 2;
const SAME_WIDTH_M = 0.001;

/** Roads whose edges the edit touches, with the width before and after at the station that changes most. */
export function widthChanges(drawing: Drawing, lines: readonly ChangedLine[], verified: readonly VerifiedWidth[]): WidthChange[] {
  const result: WidthChange[] = [];
  const done = new Set<string>();
  const after = new Map(lines.flatMap(({ before, after: path }) => before ? [[before.id, path] as const] : []));
  for (const { before } of lines) {
    const kind = before && edgeKind(before.layer), key = before ? roadKey(before) : '';
    if (!before || !kind || !key || done.has(`${kind} ${key}`)) continue;
    done.add(`${kind} ${key}`);
    const road = roadOf(drawing, before);
    if (!road) continue;
    const moved = lines.filter(line => line.before && road.edges.includes(line.before));
    const area = unionBox(moved.flatMap(line => [pathBox(line.before!.path), ...(line.after ? [pathBox(line.after)] : [])]));
    const near = ([x, y]: Vec) => x >= area.minX - 40 && x <= area.maxX + 40 && y >= area.minY - 40 && y <= area.maxY + 40;
    const field = verified.filter(item => item.kind === kind && normalKey(item.key) === key)
      .map(({ widthM, at }) => ({ widthM, at: at && drawing.frame.toLocal(at) }));
    const oldEdges = road.edges.map(edge => edge.path);
    const newEdges = road.edges.flatMap(edge => after.has(edge.id) ? after.get(edge.id) ?? [] : edge.path);
    const verifiedAt = widthProfile(road.centre.map(line => line.path), field);
    let worst: WidthChange | null = null;
    for (const { path: centre } of road.centre) {
      for (const station of stationsAlong(centre, WIDTH_STEP_M, near)) {
        const old = crossSection(centre, station, oldEdges), was = widthOf(old), now = widthOf(crossSection(centre, station, newEdges));
        if (was === null || now === null || Math.abs(now - was) < SAME_WIDTH_M || atBend(centre, old)) continue;
        if (worst && Math.abs(now - was) <= Math.abs(worst.afterM - worst.beforeM)) continue;
        worst = { road: road.name, kind, beforeM: was, afterM: now, verifiedM: verifiedAt(centre, station), at: old.p };
      }
    }
    if (worst) result.push(worst);
  }
  return result;
}

export function measureImpact(drawing: Drawing, plan: EditPlan, verified: readonly VerifiedWidth[]): Impact {
  const lines = changedLines(drawing, plan);
  const kept = lines.filter((line): line is ChangedLine & { before: Entity; after: Path } => !!line.before && !!line.after);
  const current = new Map(lines.flatMap(({ before, after }) => before ? [[before.id, after] as const] : []));
  const original = new Map(lines.flatMap(({ before }) => before ? [[before.id, before.path] as const] : []));
  const added = lines.filter(line => !line.before).map(line => line.after!);
  const impact: Impact = {
    linesChanged: kept.filter(line => line.after !== line.before.path || line.properties !== line.before.properties).length,
    linesAdded: added.length, linesRemoved: lines.filter(line => !line.after).length,
    verticesChanged: 0, maxDisplacementM: 0, lengthBeforeM: 0, lengthAfterM: 0, widths: widthChanges(drawing, lines, verified),
    locksTotal: 0, locksKept: 0, jointsBefore: 0, jointsAfter: 0, cornersBefore: 0, cornersAfter: 0,
  };
  const survivors = lines.flatMap(({ after }) => after ? pathNodes(after) : []);
  for (const { before, after } of lines) {
    if (before) {
      impact.lengthBeforeM += pathLength(before.path);
      impact.cornersBefore += cornerCount(before.path);
      impact.jointsBefore += joinedEnds(drawing, before.path, before.id, original, []).length;
      const locked = lockedNodes(before), nodes = pathNodes(before.path);
      impact.locksTotal += locked.size;
      impact.locksKept += [...locked].filter(i => survivors.some(n => samePlace(n, nodes[i]))).length;
    }
    if (after) {
      impact.lengthAfterM += pathLength(after);
      impact.cornersAfter += cornerCount(after);
      impact.jointsAfter += joinedEnds(drawing, after, before?.id, current, added).length;
    }
    if (before && after && after !== before.path) {
      impact.verticesChanged += Math.max(missingNodes(before.path, after).length, missingNodes(after, before.path).length);
      impact.maxDisplacementM = Math.max(impact.maxDisplacementM, displacement(before.path, after));
    }
  }
  return impact;
}
