import { around, lockedCoordinates, lockedNodes, LOCKED_VERTICES, nearestNode, pathBox, unionBox, type Entity, type Pick } from '../drawing';
import { pointAt, type Box } from '../geometry/element';
import { closestOnPath, pathLength, pathNodes, pointOnPath, paramOfStation, stationOf, type Path } from '../geometry/path';
import { add, dist, dot, sub, type Vec } from '../geometry/vec';
import { fitCurve } from '../ops/curves';
import { crossSection, normalAt, roadOf, shiftTogether, widthOf, type PairShift, type RoadLines } from '../ops/roads';
import { bendElement, deform as deformPath, deleteNode, FALLOFFS, insertNode, moveNodes, type DeformOptions, type Falloff } from '../ops/vertices';
import type { Change, EditPlan } from '../rules/plan';
import { missingNodes } from '../rules/impact';
import { apply, askLength, askObject, option, previewPlan, propose, type CommandContext, type Input, type Preview, type Run } from './prompt';

const plural = (n: number, one = 'vertex', many = 'vertices') => `${n} ${n === 1 ? one : many}`;
const grow = ({ minX, minY, maxX, maxY }: Box, by: number): Box => ({ minX: minX - by, minY: minY - by, maxX: maxX + by, maxY: maxY + by });

/** Box around every vertex a plan changes, before and after. Vertices outside it are checked to be untouched. */
function regionOf(ctx: CommandContext, changes: readonly Change[]): Box | undefined {
  const points = changes.flatMap(change => {
    const before = change.type === 'set' && change.path ? ctx.drawing.get(change.id)?.path : undefined;
    return before && change.type === 'set' ? [...missingNodes(before, change.path!), ...missingNodes(change.path!, before)].map(n => n.p) : [];
  });
  return points.length ? grow(unionBox(points.map(p => around(p, 0))), 0.01) : undefined;
}

interface VertexPick { entity: Entity; index: number; p: Vec }

/** Pick one vertex by clicking near it. */
function* askVertex(ctx: CommandContext, state: string, text: string, accept: (entity: Entity) => boolean = e => ctx.editable(e), only?: string): Run<VertexPick | Extract<Input, { kind: 'option' }> | null> {
  const vertexOf = ({ entity, p }: Pick): VertexPick => {
    const index = nearestNode(entity.path, p)!;
    return { entity, index, p: pathNodes(entity.path)[index].p };
  };
  const answer = yield* askObject(ctx, {
    state, text, accept: entity => accept(entity) && (!only || entity.id === only),
    preview: cursor => cursor?.pick ? { marks: [{ p: vertexOf(cursor.pick).p, kind: 'picked' }] } : null,
  });
  return answer && 'entity' in answer ? vertexOf(answer) : answer;
}

const selectedVertices = (ctx: CommandContext): VertexPick[] => [...ctx.vertices].flatMap(([id, indexes]) => {
  const entity = ctx.drawing.get(id), nodes = entity && pathNodes(entity.path);
  return entity && ctx.editable(entity) ? [...indexes].filter(i => i < nodes!.length).map(index => ({ entity, index, p: nodes![index].p })) : [];
});

const byLine = (picks: readonly VertexPick[]) => {
  const lines = new Map<Entity, number[]>();
  for (const { entity, index } of picks) lines.set(entity, [...(lines.get(entity) ?? []), index]);
  return lines;
};

export function* addVertex(ctx: CommandContext): Run {
  for (;;) {
    const pick = yield* askObject(ctx, {
      state: 'place', text: 'Specify where to add a vertex, or Enter to finish', preview: cursor => cursor?.pick ? { marks: [{ p: cursor.pick.p, kind: 'picked' }] } : null,
    });
    if (!pick || !('entity' in pick)) return;
    const path = insertNode(pick.entity.path, pick.param);
    if (path === pick.entity.path) ctx.say('There is already a vertex here.');
    else apply(ctx, { operation: 'ADDVERTEX', label: 'Vertex added', changes: [{ type: 'set', id: pick.entity.id, path }] });
  }
}

export function* deleteVertex(ctx: CommandContext): Run {
  const remove = (entity: Entity, indexes: readonly number[]): Change | string => {
    let path = entity.path;
    for (const index of [...indexes].sort((a, b) => b - a)) {
      const result = deleteNode(path, index);
      if (!result.ok) return result.reason;
      path = result.value;
    }
    return { type: 'set', id: entity.id, path };
  };
  const run = (picks: readonly VertexPick[]) => {
    const changes: Change[] = [];
    for (const [entity, indexes] of byLine(picks)) {
      const change = remove(entity, indexes);
      if (typeof change === 'string') { ctx.say(change, 'error'); return; }
      changes.push(change);
    }
    apply(ctx, { operation: 'DELVERTEX', label: `${plural(picks.length)} deleted`, changes });
  };
  const ready = selectedVertices(ctx);
  if (ready.length) return run(ready);
  for (;;) {
    const pick = yield* askVertex(ctx, 'vertex', 'Select a vertex to delete, or Enter to finish');
    if (!pick || !('entity' in pick)) return;
    run([pick]);
  }
}

/** Lock or unlock vertices. A locked vertex cannot be moved or removed by any command or correction. */
export function* lockVertex(ctx: CommandContext): Run {
  const run = (picks: readonly VertexPick[]) => {
    let locking = false;
    const changes = [...byLine(picks)].map(([entity, indexes]): Change => {
      const locked = lockedNodes(entity), nodes = pathNodes(entity.path);
      locking = indexes.some(i => !locked.has(i));
      const coordinates = indexes.map(i => nodes[i].ll!), same = (a: readonly number[]) => coordinates.some(([x, y]) => a[0] === x && a[1] === y);
      const others = lockedCoordinates(entity.properties).filter(item => !same(item));
      const next = locking ? [...others, ...coordinates] : others;
      return { type: 'set', id: entity.id, properties: { [LOCKED_VERTICES]: next.length ? next : undefined } };
    });
    apply(ctx, { operation: 'LOCKVERTEX', label: `${plural(picks.length)} ${locking ? 'locked' : 'unlocked'}`, changes });
  };
  const ready = selectedVertices(ctx);
  if (ready.length) return run(ready);
  for (;;) {
    const pick = yield* askVertex(ctx, 'vertex', 'Select a vertex to lock or unlock, or Enter to finish');
    if (!pick || !('entity' in pick)) return;
    run([pick]);
  }
}

/** Turn a straight piece into an arc, or an arc back into a straight piece. */
export function* segmentArc(ctx: CommandContext): Run {
  const pick = yield* askObject(ctx, { state: 'segment', text: 'Select a segment to bend' });
  if (!pick || !('entity' in pick)) return;
  const { entity, el } = pick, bent = (through: Vec | null) => bendElement(entity.path, el, through);
  const piece = entity.path.els[el];
  const input = yield {
    state: 'through', text: 'Specify a point the arc goes through', accepts: ['point'], options: piece.kind === 'arc' ? [option('Straight')] : [], base: pointAt(piece, 0.5),
    preview: cursor => cursor && { paths: [{ path: bent(cursor.at.p), style: 'new' }, { path: entity.path, style: 'old' }] },
  };
  if (input.kind === 'enter') return;
  const path = bent(input.kind === 'point' ? input.at.p : null), next = path.els[el];
  apply(ctx, { operation: 'SEGARC', label: next.kind === 'arc' ? `Segment bent, radius ${ctx.length(next.r)}` : 'Segment straightened', changes: [{ type: 'set', id: entity.id, path }] });
}

/** Move a vertex and ease its neighbours along, keeping anchors still. */
export function* deform(ctx: CommandContext): Run {
  const ready = selectedVertices(ctx), first = ready[0];
  const pick = first ?? (yield* askVertex(ctx, 'vertex', 'Select the vertex to move'));
  if (!pick || !('entity' in pick)) return;
  const { entity } = pick, grabbed = ready.length ? ready.filter(item => item.entity === entity).map(item => item.index) : [pick.index];
  const anchors = lockedNodes(entity), nodes = pathNodes(entity.path);
  const settings = (): DeformOptions => ({ influenceM: ctx.memory.influence, falloff: ctx.memory.falloff, maxVertices: ctx.memory.maxVertices ?? undefined, anchors });
  const planTo = (p: Vec): EditPlan => {
    const { path, weights } = deformPath(entity.path, grabbed, sub(p, pick.p), settings());
    const changes: Change[] = [{ type: 'set', id: entity.id, path }];
    return {
      operation: 'DEFORM', label: `${plural(weights.size)} moved, ${ctx.length(dist(p, pick.p))} at the grabbed vertex`, changes, correction: true, region: regionOf(ctx, changes),
      params: { influence_m: ctx.memory.influence, falloff: ctx.memory.falloff, max_vertices: ctx.memory.maxVertices, anchors: [...anchors] },
    };
  };
  for (;;) {
    const input: Input = yield {
      state: 'new-position', base: pick.p, accepts: ['point'],
      text: `Specify new position (influence ${ctx.length(ctx.memory.influence)}, ${ctx.memory.falloff}${ctx.memory.maxVertices === null ? '' : `, at most ${ctx.memory.maxVertices} each side`}, ${plural(anchors.size, 'anchor', 'anchors')})`,
      options: [option('Influence'), option('Falloff'), option('Count'), option('Anchor')],
      preview: cursor => {
        if (!cursor) return null;
        const { weights } = deformPath(entity.path, grabbed, [0, 0], settings());
        const shown = previewPlan(ctx.drawing, planTo(cursor.at.p));
        return { ...shown, marks: [...shown.marks!, ...[...anchors].map(i => ({ p: nodes[i].p, kind: 'locked' as const }))],
          labels: [...weights].filter(([, weight]) => weight < 1).map(([i, weight]) => ({ p: nodes[i].p, text: `${Math.round(weight * 100)}%` })) };
      },
    };
    if (input.kind === 'enter') return;
    if (input.kind === 'point') {
      yield* propose(ctx, planTo(input.at.p));
      return;
    }
    if (input.kind !== 'option') continue;
    if (input.key === 'I') ctx.remember({ influence: yield* askLength(ctx, 'influence', 'Specify influence distance along the line', ctx.memory.influence) });
    if (input.key === 'F') {
      const answer = yield { state: 'falloff', text: 'Select how the movement fades', accepts: [], options: [option('Linear'), option('Smooth'), option('sHarp')], fallback: ctx.memory.falloff };
      const names: Record<string, Falloff> = { L: 'linear', S: 'smooth', H: 'sharp' };
      if (answer.kind === 'option' && names[answer.key] in FALLOFFS) ctx.remember({ falloff: names[answer.key] });
    }
    if (input.key === 'C') {
      const answer = yield { state: 'count', text: 'Specify most vertices to move on each side, or 0 for no limit', accepts: ['number'], quantity: 'number', fallback: String(ctx.memory.maxVertices ?? 0) };
      if (answer.kind === 'number' && answer.value >= 0) ctx.remember({ maxVertices: Math.round(answer.value) || null });
    }
    if (input.key === 'A') {
      const answer = yield* askVertex(ctx, 'anchor', 'Select a vertex to hold still or release', undefined, entity.id);
      if (answer && 'entity' in answer) { if (anchors.has(answer.index)) anchors.delete(answer.index); else anchors.add(answer.index); }
    }
  }
}

/** Move vertices onto the nearest vertex or edge of another line, as long as it is within the correction distance. */
export function* snapVertices(ctx: CommandContext): Run {
  const picks = selectedVertices(ctx);
  while (!picks.length) {
    const input: Input = yield {
      state: 'select-vertices', text: 'Select the vertices to correct with a window, or click one', accepts: ['objects'], vertices: true, accept: entity => ctx.editable(entity),
    };
    if (input.kind === 'enter') return;
    if (input.kind !== 'objects') continue;
    for (const entity of input.ids.map(id => ctx.drawing.get(id)!)) {
      pathNodes(entity.path).forEach(({ p }, index) => {
        const box = input.box;
        if (!box || (p[0] >= box.minX && p[0] <= box.maxX && p[1] >= box.minY && p[1] <= box.maxY)) picks.push({ entity, index, p });
      });
    }
    if (!picks.length) ctx.say('No vertex in this window. Draw it around the end or the corner to correct.', 'error');
  }
  const moving = new Set(picks.map(pick => pick.entity.id));
  const kind = yield {
    state: 'target-kind', text: `Snap to, within ${ctx.length(ctx.snapCorrectionM)}`, accepts: [], options: [option('Vertex'), option('Edge'), option('Reference')], fallback: 'Edge',
  };
  const choice = kind.kind === 'option' ? kind.key : 'E', reach = ctx.snapCorrectionM;
  const sources = choice === 'R' ? [ctx.references] : [ctx.drawing];
  let missed = 0;
  const changes = [...byLine(picks)].map(([entity, indexes]): Change => {
    const locked = lockedNodes(entity), nodes = pathNodes(entity.path), targets = new Map<number, Vec>();
    for (const index of indexes) {
      if (locked.has(index)) continue;
      const { p } = nodes[index];
      let best: Vec | null = null;
      for (const source of sources) for (const other of source?.entitiesIn(around(p, reach)) ?? []) {
        if ((source === ctx.drawing && moving.has(other.id)) || !ctx.visible(other)) continue;
        const near = nearestNode(other.path, p, reach), vertex = near === null ? null : pathNodes(other.path)[near].p;
        const edge = closestOnPath(other.path, p)!;
        // A vertex a hair further than the edge is the better target, since the edge place is then almost on it.
        const target = choice === 'V' ? vertex : vertex && dist(vertex, p) <= edge.distance + 0.02 ? vertex : edge.p;
        if (target && dist(target, p) <= reach && (!best || dist(target, p) < dist(best, p))) best = target;
      }
      if (best) targets.set(index, best); else missed++;
    }
    return { type: 'set', id: entity.id, path: moveNodes(entity.path, targets.keys(), (_, i) => targets.get(i)!) };
  }).filter(change => change.type === 'set' && change.path !== ctx.drawing.get(change.id)!.path);
  if (!changes.length) {
    ctx.say(choice === 'R' && !ctx.references ? 'No reference lines are loaded.' : `Nothing to snap to within ${ctx.length(reach)}.`, 'error');
    return;
  }
  const plan: EditPlan = {
    operation: 'VSNAP', label: `${plural(picks.length - missed)} snapped`, changes, correction: true, region: regionOf(ctx, changes), params: { tolerance_m: reach, target: choice },
  };
  yield* propose(ctx, plan, missed ? `${plural(missed)} had nothing within ${ctx.length(reach)} and stay in place.` : '');
}

/** The road lines a picked line belongs to, and the centreline part nearest to the pick. */
function roadAt(ctx: CommandContext, { entity, p }: Pick): { road: RoadLines; centre: Entity } | null {
  const road = roadOf(ctx.drawing, entity);
  const centre = road?.centre.reduce<Entity | null>((best, item) =>
    !best || closestOnPath(item.path, p)!.distance < closestOnPath(best.path, p)!.distance ? item : best, null);
  return road && centre && road.edges.length ? { road, centre } : null;
}

export function pairShiftPlan(ctx: { drawing: CommandContext['drawing']; length: CommandContext['length'] }, road: RoadLines, centre: Entity, shift: PairShift): EditPlan {
  const reach = pathBox(centre.path);
  // Only the parts of the edges that run along this part of the centreline.
  const edges = road.edges.filter(edge => edge.path.els.some(el => {
    const middle = pointAt(el, 0.5), hit = closestOnPath(centre.path, middle)!;
    return hit.distance < 40 && hit.param > 0 && hit.param < centre.path.els.length;
  }));
  const lines = [centre, ...edges], paths = shiftTogether(centre.path, lines.map(item => item.path), shift);
  const changes = lines.map((item, i): Change => ({ type: 'set', id: item.id, path: paths[i] })).filter((_, i) => paths[i].els.some((el, k) => el !== lines[i].path.els[k]));
  const middle = (shift.from + shift.to) / 2, before = widthOf(crossSection(centre.path, middle, road.edges.map(edge => edge.path)));
  return {
    operation: 'PAIRSHIFT', changes, correction: true, region: grow(reach, 60),
    label: `${road.name}: both edges and the centreline moved ${ctx.length(Math.abs(shift.offset))} ${shift.offset > 0 ? 'left' : 'right'}${before === null ? '' : `, width stays ${ctx.length(before)}`}`,
    params: { road: road.name, from_station_m: shift.from, to_station_m: shift.to, taper_m: shift.taper, offset_m: shift.offset, width_m: before },
  };
}

/** Move a road sideways as one: left edge, right edge and centreline together, so its width does not change. */
export function* pairShift(ctx: CommandContext): Run {
  let found: ReturnType<typeof roadAt> = null;
  while (!found) {
    const pick = yield* askObject(ctx, { state: 'road', text: 'Select an edge or the centreline of the road' });
    if (!pick || !('entity' in pick)) return;
    found = roadAt(ctx, pick);
    if (!found) ctx.say('This line has no matching centreline and edges, so the road cannot be moved as a pair.', 'error');
  }
  const { road, centre } = found, total = pathLength(centre.path);
  let from = 0, to = total;
  const stationAt = (p: Vec) => stationOf(centre.path, closestOnPath(centre.path, p)!.param);
  const span = (): Preview => ({ paths: [centre, ...road.edges].map(({ path }) => ({ path, style: 'highlight' })),
    labels: [{ p: pointOnPath(centre.path, paramOfStation(centre.path, from)), text: 'Start' }, { p: pointOnPath(centre.path, paramOfStation(centre.path, to)), text: 'End' }] });
  const offsetBetween = (a: Vec, b: Vec) => dot(sub(b, a), normalAt(centre.path, stationAt(a)));
  const shiftBy = (offset: number): PairShift => ({ from, to, taper: from === 0 && to === total ? 0 : ctx.memory.taper, offset });
  for (;;) {
    const input: Input = yield {
      state: 'from-point', accepts: ['point', 'number'], quantity: 'length', preview: span,
      text: `Specify where the road is now, or a distance (positive is left of its direction), ${from === 0 && to === total ? 'whole road' : `${ctx.length(to - from)} with ${ctx.length(ctx.memory.taper)} taper`}`,
      options: [option('Range'), option('Taper'), option('Whole road')],
    };
    if (input.kind === 'enter') return;
    if (input.kind === 'number') { yield* propose(ctx, pairShiftPlan(ctx, road, centre, shiftBy(input.value))); return; }
    if (input.kind === 'option' && input.key === 'W') { from = 0; to = total; }
    if (input.kind === 'option' && input.key === 'T') ctx.remember({ taper: yield* askLength(ctx, 'taper', 'Specify the length over which the movement fades out', ctx.memory.taper) });
    if (input.kind === 'option' && input.key === 'R') {
      const a = yield { state: 'range-start', text: 'Specify where the movement starts', accepts: ['point'], preview: span };
      const b = yield { state: 'range-end', text: 'Specify where the movement ends', accepts: ['point'], preview: span };
      if (a.kind === 'point' && b.kind === 'point') [from, to] = [stationAt(a.at.p), stationAt(b.at.p)].sort((x, y) => x - y);
    }
    if (input.kind !== 'point') continue;
    const start = input.at.p;
    const second = yield {
      state: 'to-point', text: 'Specify where that place should be', accepts: ['point'], base: start,
      preview: cursor => cursor && previewPlan(ctx.drawing, pairShiftPlan(ctx, road, centre, shiftBy(offsetBetween(start, cursor.at.p)))),
    };
    if (second.kind !== 'point') return;
    yield* propose(ctx, pairShiftPlan(ctx, road, centre, shiftBy(offsetBetween(start, second.at.p))));
    return;
  }
}

/** Replace the vertices between two others by arcs fitted to them. */
export function* curveFit(ctx: CommandContext): Run {
  let first = null as VertexPick | null;
  for (;;) {
    const entity = first?.entity, from = first?.index ?? 0;
    const pick: VertexPick | Extract<Input, { kind: 'option' }> | null = yield* askVertex(ctx, first ? 'last-vertex' : 'first-vertex',
      `${first ? 'Select the last vertex of the curve' : `Select the first vertex of the curve (tolerance ${ctx.length(ctx.memory.curveTolerance)}; Enter to change it)`}`, item => ctx.editable(item) && !item.path.closed, entity?.id);
    if (!pick) {
      if (first) return;
      ctx.remember({ curveTolerance: yield* askLength(ctx, 'tolerance', 'Specify how far the curve may be from the vertices', ctx.memory.curveTolerance) });
      continue;
    }
    if (!('entity' in pick)) continue;
    if (!first) { first = pick; continue; }
    const path: Path = pick.entity.path, [a, b] = from < pick.index ? [from, pick.index] : [pick.index, from];
    const fit = fitCurve(path, a, b, ctx.memory.curveTolerance);
    if (!fit.ok) { ctx.say(fit.reason, 'error'); return; }
    const { arcs, worst, rms, sharpestJoint } = fit.value, degrees = sharpestJoint * 180 / Math.PI;
    const changes: Change[] = [{ type: 'set', id: pick.entity.id, path: fit.value.path }];
    const radii = fit.value.path.els.slice(a, a + arcs).flatMap(el => el.kind === 'arc' ? [ctx.length(el.r)] : []);
    yield* propose(ctx, {
      operation: 'CURVEFIT', changes, correction: true, region: regionOf(ctx, changes), params: { tolerance_m: ctx.memory.curveTolerance, rms_m: rms, worst_m: worst, joint_deg: degrees },
      label: `${plural(b - a - 1)} replaced by ${plural(arcs, 'arc', 'arcs')}${radii.length ? `, radius ${radii.join(', ')}` : ''}`,
    }, `The vertices are at most ${ctx.length(worst)} from the curve.${degrees > 2 ? ` It is not fully smooth: the sharpest joint turns ${degrees.toFixed(1)}°. Check it before you accept.` : ''}`);
    return;
  }
}

/** A grip of a selected line: a vertex, or the middle of a piece. */
export interface GripTarget { id: string; kind: 'vertex' | 'middle'; index: number }

/** Drag grips. Vertices move on their own, the middle of a straight piece moves the piece, the middle of an arc bends it. */
export function gripEdit(targets: readonly GripTarget[]) {
  return function* grip(ctx: CommandContext): Run {
    const lead = targets[0], entity = lead && ctx.drawing.get(lead.id);
    if (!entity || !targets.every(target => ctx.drawing.get(target.id))) return;
    const piece = lead.kind === 'middle' ? entity.path.els[lead.index] : null;
    const base = piece ? pointAt(piece, 0.5) : pathNodes(entity.path)[lead.index].p;
    const changesTo = (p: Vec): Change[] => {
      if (piece?.kind === 'arc') return [{ type: 'set', id: entity.id, path: bendElement(entity.path, lead.index, p) }];
      const moving = new Map<string, Set<number>>();
      for (const { id, kind, index } of targets) {
        const set = moving.get(id) ?? new Set<number>(), count = pathNodes(ctx.drawing.get(id)!.path).length;
        set.add(index);
        if (kind === 'middle') set.add((index + 1) % count);
        moving.set(id, set);
      }
      const by = sub(p, base);
      return [...moving].map(([id, set]) => ({ type: 'set', id, path: moveNodes(ctx.drawing.get(id)!.path, set, q => add(q, by)) }));
    };
    const input = yield {
      state: 'grip', text: piece?.kind === 'arc' ? 'Specify a point the arc goes through' : 'Specify stretch point', accepts: ['point'], base,
      preview: cursor => cursor && previewPlan(ctx.drawing, { operation: 'GRIP', label: '', changes: changesTo(cursor.at.p) }),
    };
    if (input.kind !== 'point') return;
    const changes = changesTo(input.at.p), moved = dist(base, input.at.p);
    apply(ctx, { operation: 'GRIP', label: `${piece ? 'Segment' : plural(targets.length)} moved ${ctx.length(moved)}`, changes });
  };
}
