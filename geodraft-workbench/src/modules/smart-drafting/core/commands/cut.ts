import { around, lockedNodes, pathBox, type Entity, type Pick } from '../drawing';
import { closePath, closestOnPath, pathLength, pathNodes, pathOf, reversePath, signedArea, type Path } from '../geometry/path';
import { breakPath, extendPath, joinPaths, nearerStart, trimPath } from '../ops/cutting';
import { densifyCurve, simplifyPath, straighten } from '../ops/curves';
import { offsetPath, sideOf } from '../ops/offset';
import type { Result } from '../ops/result';
import type { Change, EditPlan } from '../rules/plan';
import { apply, askLength, askObject, askObjects, drafted, option, previewPlan, propose, type CommandContext, type Input, type Preview, type Run } from './prompt';

/** The parts left of a line: the first keeps its identity and the others become new lines with the same properties. */
const keepParts = ({ id, layer, properties }: Entity, parts: readonly Path[]): Change[] => parts.map((path, i) =>
  i ? { type: 'add', layer, path, properties: { ...properties } } : { type: 'set', id, path });

/** Lines on each side that EXTEND looks at, in metres. */
const EXTEND_REACH_M = 300;

function* trimOrExtend(ctx: CommandContext, kind: 'TRIM' | 'EXTEND'): Run {
  const trimming = kind === 'TRIM', edgeName = trimming ? 'cutting edges' : 'boundary edges';
  let edges: Entity[] | null = null, done = 0;
  const planFor = ({ entity, param, p }: Pick): Result<EditPlan> => {
    const near = trimming ? pathBox(entity.path) : around(p, EXTEND_REACH_M);
    const others = (edges ?? ctx.drawing.entitiesIn(near)).filter(other => other.id !== entity.id && ctx.visible(other)).map(other => other.path);
    if (trimming) {
      const result = trimPath(entity.path, param, others);
      return result.ok ? { ok: true, value: { operation: kind, label: 'Line trimmed', changes: keepParts(entity, result.value) } } : result;
    }
    const result = extendPath(entity.path, nearerStart(entity.path, p), others);
    return result.ok ? { ok: true, value: { operation: kind, label: `Line extended by ${ctx.length(result.value.added)}`, changes: [{ type: 'set', id: entity.id, path: result.value.path }] } } : result;
  };
  for (;;) {
    const answer: Pick | { kind: 'option'; key: string } | null = yield* askObject(ctx, {
      state: 'pick', text: `Select object to ${kind.toLowerCase()}, using ${edges ? `${edges.length} chosen ${edgeName}` : 'all visible lines as edges'}`,
      options: [option(trimming ? 'cuTting edges' : 'Boundary edges'), ...(done ? [option('Undo')] : [])],
      preview: cursor => {
        const plan = cursor?.pick && planFor(cursor.pick);
        return plan && plan.ok ? previewPlan(ctx.drawing, plan.value) : null;
      },
    });
    if (!answer) return;
    if (!('entity' in answer)) {
      if (answer.key === 'U') { ctx.say(`Undone: ${ctx.host.undo() ?? 'nothing'}`); done--; continue; }
      ctx.select([]);
      const chosen = yield* askObjects(ctx, `Select ${edgeName}`, entity => ctx.visible(entity));
      edges = chosen.length ? chosen : null;
      continue;
    }
    const plan = planFor(answer);
    if (!plan.ok) ctx.say(plan.reason, 'error');
    else if (apply(ctx, plan.value)) done++;
  }
}
export const trim = (ctx: CommandContext) => trimOrExtend(ctx, 'TRIM');
export const extend = (ctx: CommandContext) => trimOrExtend(ctx, 'EXTEND');

export function* offset(ctx: CommandContext): Run {
  let distance: number | null = null, through = false, toCurrent = false;
  while (distance === null && !through) {
    const input: Input = yield {
      state: 'distance', text: 'Specify offset distance', accepts: ['number', 'point'], quantity: 'length', fallback: ctx.length(ctx.memory.offset),
      options: [option('Through'), option('Layer')],
    };
    if (input.kind === 'enter') distance = ctx.memory.offset;
    else if (input.kind === 'number') distance = Math.abs(input.value);
    else if (input.kind === 'option' && input.key === 'T') through = true;
    else if (input.kind === 'option') {
      const layer = yield { state: 'layer', text: 'Put offset lines on', accepts: [], options: [option('Current layer'), option('Source layer')], fallback: 'Source layer' };
      toCurrent = layer.kind === 'option' && layer.key === 'C';
    } else if (input.kind === 'point') {
      const second = yield { state: 'distance-second', text: 'Specify second point', accepts: ['point'], base: input.at.p };
      if (second.kind === 'point') distance = Math.hypot(second.at.p[0] - input.at.p[0], second.at.p[1] - input.at.p[1]);
    }
    if (distance === 0) { ctx.say('The offset distance must be more than zero.', 'error'); distance = null; }
  }
  if (distance) ctx.remember({ offset: distance });
  for (;;) {
    const pick = yield* askObject(ctx, { state: 'object', text: 'Select object to offset, or Enter to finish', accept: entity => ctx.visible(entity) });
    if (!pick || !('entity' in pick)) return;
    const { entity } = pick;
    const at = (p: [number, number]) => {
      const size = through ? closestOnPath(entity.path, p)?.distance ?? 0 : distance!;
      return offsetPath(entity.path, sideOf(entity.path, p) * size);
    };
    const side = yield {
      state: 'side', text: through ? 'Specify a point the offset line goes through' : 'Specify a point on the side to offset', accepts: ['point'],
      preview: cursor => {
        const result = cursor && at(cursor.at.p);
        return result?.ok ? { paths: [{ path: result.value, style: 'new' }] } : { paths: [{ path: entity.path, style: 'highlight' }] };
      },
    };
    if (side.kind !== 'point') return;
    const result = at(side.at.p);
    if (!result.ok) { ctx.say(result.reason, 'error'); continue; }
    const size = through ? closestOnPath(entity.path, side.at.p)!.distance : distance!;
    apply(ctx, {
      operation: 'OFFSET', label: `Line offset by ${ctx.length(size)}`,
      changes: [{ type: 'add', layer: toCurrent ? ctx.layer : entity.layer, path: result.value, properties: { ...drafted('OFFSET', entity), offset_m: size } }],
    });
  }
}

function joinPlan(ctx: CommandContext, entities: readonly Entity[], gap: number): Result<EditPlan> {
  const result = joinPaths(entities.map(entity => entity.path), gap);
  if (!result.ok) return result;
  const { path, bridged } = result.value, [first, ...rest] = entities;
  const layers = new Set(entities.map(entity => entity.layer)).size;
  if (layers > 1) ctx.say('These lines are on different layers. The result stays on the layer of the first one.');
  return { ok: true, value: {
    operation: 'JOIN', changes: [{ type: 'set', id: first.id, path }, ...rest.map(({ id }): Change => ({ type: 'remove', id }))],
    label: `${entities.length} lines joined${bridged ? `, ${bridged} ${bridged === 1 ? 'gap' : 'gaps'} bridged` : ''}${path.closed ? ' into a closed outline' : ''}`,
  } };
}

export function* join(ctx: CommandContext): Run {
  const entities = yield* askObjects(ctx, 'Select the lines to join');
  if (!entities.length) return;
  const gap = yield* askLength(ctx, 'gap', 'Specify the largest gap to bridge', ctx.memory.joinGap);
  ctx.remember({ joinGap: gap });
  const plan = joinPlan(ctx, entities, gap);
  if (plan.ok) yield* propose(ctx, plan.value);
  else ctx.say(plan.reason, 'error');
}

export function* breakLine(ctx: CommandContext): Run {
  const pick = yield* askObject(ctx, { state: 'object', text: 'Select object at the first break point' });
  if (!pick || !('entity' in pick)) return;
  const { entity } = pick;
  let first = pick.param;
  const planFor = (second: number): Result<EditPlan> => {
    const parts = breakPath(entity.path, first, second);
    return parts.ok ? { ok: true, value: { operation: 'BREAK', label: first === second ? 'Line split at a point' : 'Line broken between two points', changes: keepParts(entity, parts.value) } } : parts;
  };
  for (;;) {
    const input: Input = yield {
      state: 'second-point', text: 'Specify second break point', accepts: ['point'], options: [option('First point'), option('Same point')],
      preview: cursor => {
        const plan = cursor && planFor(closestOnPath(entity.path, cursor.at.p)!.param);
        return plan?.ok ? previewPlan(ctx.drawing, plan.value) : null;
      },
    };
    if (input.kind === 'option' && input.key === 'F') {
      const again = yield { state: 'first-point', text: 'Specify first break point', accepts: ['point'] };
      if (again.kind === 'point') first = closestOnPath(entity.path, again.at.p)!.param;
      continue;
    }
    if (input.kind === 'enter') return;
    const plan = planFor(input.kind === 'point' ? closestOnPath(entity.path, input.at.p)!.param : first);
    if (plan.ok) apply(ctx, plan.value);
    else ctx.say(plan.reason, 'error');
    return;
  }
}

/** Edit a polyline as a whole. Vertices are edited with grips, ADDVERTEX and DELVERTEX. */
export function* polylineEdit(ctx: CommandContext): Run {
  const ready = ctx.selection.length === 1 ? ctx.drawing.get(ctx.selection[0]) : undefined;
  const pick = ready && ctx.editable(ready) ? { entity: ready } : yield* askObject(ctx, { state: 'object', text: 'Select polyline' });
  if (!pick || !('entity' in pick)) return;
  const { id } = pick.entity;
  for (;;) {
    const entity = ctx.drawing.get(id);
    if (!entity) return;
    const { path } = entity, locked = lockedNodes(entity);
    const input: Input = yield {
      state: 'option', text: `Enter an option (${pathNodes(path).length} vertices, ${ctx.length(pathLength(path))})`, accepts: [], fallback: 'eXit',
      options: [option(path.closed ? 'Open' : 'Close'), option('Join'), option('Simplify'), option('Densify'), option('sTraighten arcs'), option('Reverse'), option('eXit')],
      preview: (): Preview => ({ paths: [{ path, style: 'highlight' }] }),
    };
    if (input.kind !== 'option' || input.key === 'X') return;
    const set = (label: string, next: Path): EditPlan => ({ operation: 'PEDIT', label, changes: [{ type: 'set', id, path: next }] });
    if (input.key === 'C') yield* propose(ctx, set('Polyline closed', closePath(path)));
    else if (input.key === 'O') yield* propose(ctx, set('Closing segment removed', pathOf(path.els.slice(0, -1))));
    else if (input.key === 'R') yield* propose(ctx, set('Direction reversed', reversePath(path)), path.closed ? `Area ${ctx.area(Math.abs(signedArea(path)))}.` : '');
    else if (input.key === 'T') yield* propose(ctx, set('Arcs replaced by straight segments', straighten(path)));
    else if (input.key === 'J') {
      ctx.select([]);
      const others = (yield* askObjects(ctx, 'Select lines to join to it')).filter(other => other.id !== id);
      const gap = yield* askLength(ctx, 'gap', 'Specify the largest gap to bridge', ctx.memory.joinGap);
      const plan = joinPlan(ctx, [entity, ...others], gap);
      if (plan.ok) yield* propose(ctx, plan.value); else ctx.say(plan.reason, 'error');
    } else if (input.key === 'S') {
      const tolerance = yield* askLength(ctx, 'simplify-tolerance', 'Specify how far the line may move', ctx.memory.simplifyTolerance);
      ctx.remember({ simplifyTolerance: tolerance });
      const { path: next, removed } = simplifyPath(path, tolerance, locked);
      if (removed) yield* propose(ctx, set(`${removed} redundant ${removed === 1 ? 'vertex' : 'vertices'} removed`, next));
      else ctx.say('No vertex can be removed within this tolerance.');
    } else if (input.key === 'D') {
      const tolerance = yield* askLength(ctx, 'densify-tolerance', 'Specify the largest gap between the curve and its segments', ctx.memory.simplifyTolerance);
      const { path: next, added } = densifyCurve(path, 0, path.els.length, Math.max(tolerance, 0.001));
      if (added) yield* propose(ctx, set(`${added} ${added === 1 ? 'vertex' : 'vertices'} added on curves`, next));
      else ctx.say('The curves of this line already have enough vertices.');
    }
  }
}
