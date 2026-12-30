import type { Pick } from '../drawing';
import { line, node, pointAt, subElement, type Element } from '../geometry/element';
import { pathOf, type Path } from '../geometry/path';
import { dist } from '../geometry/vec';
import {
  applyCut, chamferCorner, filletAll, filletCorner, filletSide, isCorner, largestRadius, removedLength, solveChamfer, solveFillet, type Cut, type FilletSide,
} from '../ops/fillet';
import { fail, ok, type Result } from '../ops/result';
import type { Change, EditPlan } from '../rules/plan';
import { askLength, askObject, drafted, option, previewPlan, propose, type CommandContext, type Preview, type Prompt, type Run } from './prompt';

/** A bend or bevel that goes between two pieces, and where each piece now ends. */
interface Corner { piece: Element | null; first: Cut; second: Cut }
type Solve = (a: FilletSide, b: FilletSide) => Result<Corner>;

/** An end that runs past the corner by more than this (20 ft) is not left over from drawing: the road goes on there. */
const LONGEST_STUB_M = 6.096;

/** Whether trimming would take away a line that goes on past the corner, as the main road does at a T junction. */
function runsOn({ entity, el }: Pick, cut: Cut, corner: Cut | null): boolean {
  const piece = entity.path.els[el], toCorner = corner ? dist(pointAt(piece, cut.at), pointAt(piece, corner.at)) : 0;
  return removedLength(entity.path, el, cut) - toCorner > LONGEST_STUB_M;
}

/** A size in the middle of a sentence. The unit keeps its capitals. */
const inner = (size: string) => size.charAt(0).toLowerCase() + size.slice(1);

/** Fit a corner between two pieces of the same line, taking out a bend that is already there. */
function cornerWithin(path: Path, i: number, k: number, solve: Solve): Result<Path> {
  const [from, to] = i < k ? [i, k] : [k, i];
  if (to - from > 2 || (to - from === 2 && path.els[from + 1].kind === 'line' && path.els.length > 3 && path.closed)) {
    return fail('Pick two pieces that are next to each other, or that have one bend between them.');
  }
  const a = path.els[from], b = path.els[to];
  const solved = solve({ el: a, pick: a.a.p, canExtendStart: false, canExtendEnd: true }, { el: b, pick: b.b.p, canExtendStart: true, canExtendEnd: false });
  if (!solved.ok) return solved;
  const { piece, first, second } = solved.value;
  if (first.keep !== 'start' || second.keep !== 'end') return fail('This size does not fit this corner.');
  const left = subElement(a, 0, first.at), right = subElement(b, second.at, 1);
  return ok(pathOf([...path.els.slice(0, from), left, ...(piece ? [piece] : []), right, ...path.els.slice(to + 1)], path.closed));
}

/** `note` tells which lines were left whole. */
type CornerPlan = { edit: EditPlan; note: string };

function planCorner(ctx: CommandContext, operation: string, label: string, a: Pick, b: Pick, trim: boolean, solve: Solve,
  wrapped: (path: Path, index: number) => Result<Path>): Result<CornerPlan> {
  const params = { picks: [a.entity.id, b.entity.id], trim };
  const plan = (changes: Change[], note = ''): Result<CornerPlan> => ok({ edit: { operation, label, changes, params }, note });
  if (a.entity.id === b.entity.id && trim) {
    if (a.el === b.el) return fail('Pick two different pieces of the line.');
    const { path } = a.entity, last = path.els.length - 1;
    const around = path.closed && Math.min(a.el, b.el) === 0 && Math.max(a.el, b.el) === last && last > 1;
    const next = around ? wrapped(path, last) : cornerWithin(path, a.el, b.el, solve);
    return next.ok ? plan([{ type: 'set', id: a.entity.id, path: next.value }]) : next;
  }
  const sides = [filletSide(a.entity.path, a.el, a.p), filletSide(b.entity.path, b.el, b.p)] as const, solved = solve(...sides);
  if (!solved.ok) return solved;
  if (trim && (a.entity.path.closed || b.entity.path.closed)) return fail('Trimming would open a closed outline. Turn Trim off to add only the new piece.');
  const { piece, first, second } = solved.value, corner = solveFillet(...sides, 0);
  const cuts = trim ? [{ pick: a, cut: first, corner: corner.ok ? corner.value.first : null }, { pick: b, cut: second, corner: corner.ok ? corner.value.second : null }] : [];
  const trimmed = cuts.filter(item => !runsOn(item.pick, item.cut, item.corner)), whole = cuts.length - trimmed.length;
  // Lines on one layer get the new piece on that layer. Otherwise it goes to the current layer.
  const layer = a.entity.layer === b.entity.layer ? a.entity.layer : ctx.layer;
  return plan([
    ...trimmed.map(({ pick: { entity, el }, cut }): Change => ({ type: 'set', id: entity.id, path: applyCut(entity.path, el, cut) })),
    ...(piece ? [{ type: 'add', layer, path: { els: [piece], closed: false }, properties: drafted(operation) }] as Change[] : []),
  ], whole === 2 ? 'Both lines go on past the corner and stay whole.' : whole ? 'The line that goes on past the corner stays whole.' : '');
}

/** Shared by FILLET and CHAMFER: options, first object, second object with a live preview, then confirm. */
function* cornerCommand(ctx: CommandContext, kind: {
  operation: 'FILLET' | 'CHAMFER';
  size(): string;
  options: Prompt['options'];
  set(key: string): Run<void>;
  solve(): Solve;
  wrapped(path: Path, index: number): Result<Path>;
  all(path: Path): { path: Path; rounded: number; skipped: number };
  hint?(a: Pick, b: Pick): string;
}): Run {
  let multiple = false;
  do {
    let first: Pick | null = null;
    while (!first) {
      const answer: Pick | { kind: 'option'; key: string } | null = yield* askObject(ctx, {
        state: 'first-object', text: `${kind.size()}, ${ctx.memory.filletTrim ? 'trim' : 'no trim'}. Select first object`,
        options: [...kind.options!, option('Trim'), option('Polyline'), ...(multiple ? [] : [option('Multiple')])], preview: highlight,
      });
      if (!answer) return;
      if ('entity' in answer) first = answer;
      else if (answer.key === 'M') multiple = true;
      else if (answer.key === 'T') {
        const input = yield { state: 'trim-mode', text: 'Trim the lines to the new corner?', accepts: [], options: [option('Trim'), option('No trim')], fallback: ctx.memory.filletTrim ? 'Trim' : 'No trim' };
        if (input.kind === 'option') ctx.remember({ filletTrim: input.key === 'T' });
      } else if (answer.key === 'P') {
        const line = yield* askObject(ctx, { state: 'polyline', text: 'Select a line to change all its corners', preview: cursor => cursor?.pick ? { paths: [{ path: kind.all(cursor.pick.entity.path).path, style: 'new' }] } : null });
        if (!line || !('entity' in line)) return;
        const { path, rounded, skipped } = kind.all(line.entity.path);
        if (!rounded) ctx.say('No corner of this line can take this size.', 'error');
        else yield* propose(ctx, { operation: kind.operation, label: `${kind.operation === 'FILLET' ? 'Fillet' : 'Chamfer'} on ${rounded} ${rounded === 1 ? 'corner' : 'corners'}, ${inner(kind.size())}`, changes: [{ type: 'set', id: line.entity.id, path }] },
          skipped ? `${skipped} ${skipped === 1 ? 'corner is' : 'corners are'} too tight and stay as they are.` : '');
        return;
      } else yield* kind.set(answer.key);
    }
    const a: Pick = first;
    const label = `${kind.operation === 'FILLET' ? 'Fillet' : 'Chamfer'}, ${inner(kind.size())}`;
    const planned = (b: Pick) => planCorner(ctx, kind.operation, label, a, b, ctx.memory.filletTrim, kind.solve(), kind.wrapped);
    for (;;) {
      const answer: Pick | { kind: 'option'; key: string } | null = yield* askObject(ctx, {
        state: 'second-object', text: 'Select second object', options: kind.options,
        preview: cursor => {
          const plan = cursor?.pick && !(cursor.pick.entity.id === a.entity.id && cursor.pick.el === a.el) ? planned(cursor.pick) : null;
          const chosen: Preview = { paths: [{ path: { els: [a.entity.path.els[a.el]], closed: false }, style: 'highlight' }] };
          return plan?.ok ? { ...previewPlan(ctx.drawing, plan.value.edit) } : chosen;
        },
      });
      if (!answer) return;
      if (!('entity' in answer)) { yield* kind.set(answer.key); continue; }
      const plan = planned(answer);
      if (plan.ok) {
        yield* propose(ctx, plan.value.edit, plan.value.note);
        break;
      }
      ctx.say([plan.reason, kind.hint?.(a, answer)].filter(Boolean).join(' '), 'error');
    }
  } while (multiple);
}

const highlight = (cursor: { pick: Pick | null } | null): Preview | null =>
  cursor?.pick ? { paths: [{ path: { els: [cursor.pick.entity.path.els[cursor.pick.el]], closed: false }, style: 'highlight' }] } : null;

export const fillet = (ctx: CommandContext): Run => cornerCommand(ctx, {
  operation: 'FILLET',
  size: () => `Radius ${ctx.length(ctx.memory.filletRadius)}`,
  options: [option('Radius')],
  *set() { ctx.remember({ filletRadius: yield* askLength(ctx, 'radius', 'Specify fillet radius', ctx.memory.filletRadius) }); },
  solve: () => (a, b) => {
    const solved = solveFillet(a, b, ctx.memory.filletRadius);
    return solved.ok ? ok({ piece: solved.value.arc, first: solved.value.first, second: solved.value.second }) : solved;
  },
  wrapped: (path, index) => filletCorner(path, index, ctx.memory.filletRadius),
  all: path => filletAll(path, ctx.memory.filletRadius),
  hint(a, b) {
    const most = largestRadius(filletSide(a.entity.path, a.el, a.p), filletSide(b.entity.path, b.el, b.p));
    return most > 0.01 && most < 1e4 ? `The largest radius that fits is about ${ctx.length(most)}.` : '';
  },
});

export const chamfer = (ctx: CommandContext): Run => cornerCommand(ctx, {
  operation: 'CHAMFER',
  size: () => `Distances ${ctx.length(ctx.memory.chamfer[0])} and ${ctx.length(ctx.memory.chamfer[1])}`,
  options: [option('Distance')],
  *set() {
    const d1 = yield* askLength(ctx, 'distance-1', 'Specify first chamfer distance', ctx.memory.chamfer[0]);
    ctx.remember({ chamfer: [d1, yield* askLength(ctx, 'distance-2', 'Specify second chamfer distance', d1)] });
  },
  solve: () => (a, b) => {
    const solved = solveChamfer(a, b, ...ctx.memory.chamfer);
    if (!solved.ok) return solved;
    const { bevel: [p, q], first, second } = solved.value;
    return ok({ piece: line(node(p), node(q)), first, second });
  },
  wrapped: (path, index) => chamferCorner(path, index, ...ctx.memory.chamfer),
  all(path) {
    let next = path, rounded = 0, skipped = 0;
    for (let i = path.els.length - 1; i >= 0; i--) {
      if (!isCorner(next, i)) continue;
      const result = chamferCorner(next, i, ...ctx.memory.chamfer);
      if (result.ok) { next = result.value; rounded++; } else skipped++;
    }
    return { path: next, rounded, skipped };
  },
});
