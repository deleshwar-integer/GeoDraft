import type { Entity } from '../drawing';
import { transformPath, pathNodes, type Path } from '../geometry/path';
import { add, angleOf, dist, mirror, mul, rotate, sub, type Vec } from '../geometry/vec';
import { moveNodes } from '../ops/vertices';
import type { Change, EditPlan } from '../rules/plan';
import { apply, askObjects, drafted, option, propose, type CommandContext, type Input, type Preview, type Run } from './prompt';

const shown = (paths: Path[]): Preview => ({ paths: paths.map(path => ({ path, style: 'new' })) });
const count = (entities: readonly Entity[]) => `${entities.length} ${entities.length === 1 ? 'line' : 'lines'}`;

const setAll = (entities: readonly Entity[], move: (path: Path) => Path): Change[] => entities.map(({ id, path }) => ({ type: 'set', id, path: move(path) }));
const copyAll = (operation: string, entities: readonly Entity[], move: (path: Path) => Path): Change[] =>
  entities.map(entity => ({ type: 'add', layer: entity.layer, path: move(entity.path), properties: drafted(operation, entity) }));

const shift = (by: Vec) => (path: Path) => transformPath(path, p => add(p, by));

/** Ask for a movement: two points, or a displacement typed as a coordinate. */
function* askBase(text: string): Run<Vec | null> {
  const input = yield { state: 'base-point', text, accepts: ['point'] };
  return input.kind === 'point' ? input.at.p : null;
}

export function* move(ctx: CommandContext): Run {
  const entities = yield* askObjects(ctx);
  if (!entities.length) return;
  const base = yield* askBase('Specify base point');
  if (!base) return;
  const input = yield {
    state: 'second-point', text: 'Specify second point', accepts: ['point'], base,
    preview: cursor => cursor && shown(entities.map(({ path }) => shift(sub(cursor.at.p, base))(path))),
  };
  if (input.kind !== 'point') return;
  const by = sub(input.at.p, base);
  apply(ctx, { operation: 'MOVE', label: `${count(entities)} moved ${ctx.length(Math.hypot(...by))}`, changes: setAll(entities, shift(by)) });
}

export function* copy(ctx: CommandContext): Run {
  const entities = yield* askObjects(ctx);
  if (!entities.length) return;
  const base = yield* askBase('Specify base point');
  if (!base) return;
  for (;;) {
    const input: Input = yield {
      state: 'copy-point', text: 'Specify second point, or Enter to finish', accepts: ['point'], base,
      preview: cursor => cursor && shown(entities.map(({ path }) => shift(sub(cursor.at.p, base))(path))),
    };
    if (input.kind !== 'point') return;
    apply(ctx, { operation: 'COPY', label: `${count(entities)} copied`, changes: copyAll('COPY', entities, shift(sub(input.at.p, base))) });
  }
}

/** Shared by ROTATE and SCALE: a base point, then a value typed, shown by a point, or measured against a reference. */
function* turnOrScale(ctx: CommandContext, kind: 'ROTATE' | 'SCALE'): Run {
  const entities = yield* askObjects(ctx);
  if (!entities.length) return;
  const base = yield* askBase('Specify base point');
  if (!base) return;
  const rotating = kind === 'ROTATE', measure = (p: Vec) => rotating ? angleOf(sub(p, base)) : dist(p, base);
  const transform = (value: number) => (path: Path) => rotating ? transformPath(path, p => rotate(p, base, value))
    : transformPath(path, p => add(base, mul(sub(p, base), value)), value);
  let copying = false, reference: number | null = null;
  const valueOf = (measured: number) => reference === null ? measured : rotating ? measured - reference : measured / reference;
  for (;;) {
    const input: Input = yield {
      state: reference === null ? 'value' : 'new-value', base, accepts: ['number', 'point'],
      quantity: rotating ? 'angle' : reference === null ? 'number' : 'length',
      text: reference === null ? rotating ? 'Specify rotation angle' : 'Specify scale factor' : rotating ? 'Specify the new angle' : 'Specify the new length',
      options: reference === null ? [...(copying ? [] : [option('Copy')]), option('Reference')] : [],
      preview: cursor => {
        const value = cursor ? valueOf(measure(cursor.at.p)) : 0;
        return rotating || value > 0 ? shown(entities.map(({ path }) => transform(value)(path))) : null;
      },
    };
    if (input.kind === 'option' && input.key === 'C') { copying = true; continue; }
    if (input.kind === 'option') {
      const from = yield { state: 'reference', text: rotating ? 'Specify the reference angle, or its first point' : 'Specify the reference length, or its first point', accepts: ['number', 'point'], quantity: rotating ? 'angle' : 'length', base };
      if (from.kind === 'number') reference = from.value;
      if (from.kind === 'point') {
        const to = yield { state: 'reference-second', text: 'Specify second point', accepts: ['point'], base: from.at.p };
        if (to.kind !== 'point') return;
        reference = rotating ? angleOf(sub(to.at.p, from.at.p)) : dist(from.at.p, to.at.p);
      }
      if (!rotating && !(reference! > 0)) { ctx.say('The reference length must be more than zero.', 'error'); reference = null; }
      continue;
    }
    if (input.kind === 'enter') return;
    const value = input.kind === 'number' ? valueOf(input.value) : input.kind === 'point' ? valueOf(measure(input.at.p)) : 0;
    if (!rotating && !(value > 0)) { ctx.say('The scale factor must be more than zero.', 'error'); continue; }
    const label = rotating ? `${count(entities)} rotated ${(value * 180 / Math.PI).toFixed(2)}°` : `${count(entities)} scaled by ${Number(value.toFixed(6))}`;
    apply(ctx, { operation: kind, label, changes: copying ? copyAll(kind, entities, transform(value)) : setAll(entities, transform(value)) });
    return;
  }
}
export const rotateCommand = (ctx: CommandContext) => turnOrScale(ctx, 'ROTATE');
export const scaleCommand = (ctx: CommandContext) => turnOrScale(ctx, 'SCALE');

export function* mirrorCommand(ctx: CommandContext): Run {
  const entities = yield* askObjects(ctx);
  if (!entities.length) return;
  const first = yield { state: 'line-first', text: 'Specify first point of mirror line', accepts: ['point'] };
  if (first.kind !== 'point') return;
  const a = first.at.p, flip = (b: Vec) => (path: Path) => transformPath(path, p => mirror(p, a, b), -1);
  const second = yield {
    state: 'line-second', text: 'Specify second point of mirror line', accepts: ['point'], base: a,
    preview: cursor => cursor && dist(a, cursor.at.p) > 0 ? shown(entities.map(({ path }) => flip(cursor.at.p)(path))) : null,
  };
  if (second.kind !== 'point' || dist(a, second.at.p) === 0) return;
  const mirrored = flip(second.at.p);
  const erase = yield {
    state: 'erase-source', text: 'Erase source objects?', accepts: [], options: [option('Yes'), option('No')], fallback: 'No',
    preview: () => shown(entities.map(({ path }) => mirrored(path))),
  };
  const replace = erase.kind === 'option' && erase.key === 'Y';
  apply(ctx, { operation: 'MIRROR', label: `${count(entities)} mirrored`, changes: replace ? setAll(entities, mirrored) : copyAll('MIRROR', entities, mirrored) });
}

/** Move the vertices inside the windows. Lines picked one by one move whole. */
export function* stretch(ctx: CommandContext): Run {
  const chosen = new Map<string, Set<number>>();
  for (const [id, indexes] of ctx.vertices) if (indexes.size) chosen.set(id, new Set(indexes));
  const total = () => [...chosen.values()].reduce((sum, set) => sum + set.size, 0);
  const marks = (): Preview['marks'] => [...chosen].flatMap(([id, set]) => {
    const nodes = pathNodes(ctx.drawing.get(id)!.path);
    return [...set].map(i => ({ p: nodes[i].p, kind: 'picked' as const }));
  });
  while (!chosen.size || !ctx.vertices.size) {
    const input: Input = yield {
      state: 'select-crossing', text: chosen.size ? `Select vertices with a window (${total()} selected)` : 'Select the vertices to stretch with a window',
      accepts: ['objects'], accept: entity => ctx.editable(entity), preview: () => ({ marks: marks() }),
    };
    if (input.kind === 'enter') break;
    if (input.kind !== 'objects') continue;
    for (const id of input.ids) {
      const { path } = ctx.drawing.get(id)!, box = input.box;
      const inside = pathNodes(path).flatMap(({ p: [x, y] }, i) => !box || (x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY) ? [i] : []);
      const set = chosen.get(id) ?? new Set<number>();
      inside.forEach(i => input.remove ? set.delete(i) : set.add(i));
      if (set.size) chosen.set(id, set); else chosen.delete(id);
    }
  }
  if (!chosen.size) return;
  const base = yield* askBase('Specify base point');
  if (!base) return;
  const stretched = (by: Vec): Change[] => [...chosen].map(([id, set]) => ({ type: 'set', id, path: moveNodes(ctx.drawing.get(id)!.path, set, p => add(p, by)) }));
  const input = yield {
    state: 'second-point', text: 'Specify second point', accepts: ['point'], base,
    preview: cursor => cursor && shown(stretched(sub(cursor.at.p, base)).flatMap(change => change.type === 'set' && change.path ? [change.path] : [])),
  };
  if (input.kind !== 'point') return;
  const by = sub(input.at.p, base);
  apply(ctx, { operation: 'STRETCH', label: `${total()} ${total() === 1 ? 'vertex' : 'vertices'} stretched ${ctx.length(Math.hypot(...by))}`, changes: stretched(by) });
}

export function* erase(ctx: CommandContext): Run {
  const entities = yield* askObjects(ctx);
  if (entities.length) apply(ctx, { operation: 'ERASE', label: `${count(entities)} erased`, changes: entities.map(({ id }) => ({ type: 'remove', id })) });
}

/** Move, turn and optionally scale lines so that one or two of their points land on given places. */
export function* align(ctx: CommandContext): Run {
  const entities = yield* askObjects(ctx);
  if (!entities.length) return;
  const pairs: [Vec, Vec][] = [];
  const guide = (): Preview => ({ labels: pairs.map(([, to], i) => ({ p: to, text: String(i + 1) })) });
  for (const name of ['first', 'second']) {
    const from = yield { state: `${name}-source`, text: `Specify ${name} source point${pairs.length ? ', or Enter to only move' : ''}`, accepts: ['point'], preview: guide };
    if (from.kind !== 'point') break;
    const to = yield { state: `${name}-destination`, text: `Specify ${name} destination point`, accepts: ['point'], base: from.at.p, preview: guide };
    if (to.kind !== 'point') return;
    pairs.push([from.at.p, to.at.p]);
  }
  if (!pairs.length) return;
  const [[s1, d1], second] = pairs;
  let turn = 0, scale = 1;
  if (second) {
    const [s2, d2] = second;
    if (dist(s1, s2) < 1e-6 || dist(d1, d2) < 1e-6) { ctx.say('The two source points and the two destination points must be apart.', 'error'); return; }
    turn = angleOf(sub(d2, d1)) - angleOf(sub(s2, s1));
    const answer = yield { state: 'scale', text: 'Scale objects to fit the two points?', accepts: [], options: [option('Yes'), option('No')], fallback: 'No' };
    if (answer.kind === 'option' && answer.key === 'Y') scale = dist(d1, d2) / dist(s1, s2);
  }
  const place = (path: Path) => transformPath(path, p => add(d1, mul(sub(rotate(p, s1, turn), s1), scale)), scale);
  const plan: EditPlan = {
    operation: 'ALIGN', changes: setAll(entities, place), params: { moved_m: dist(s1, d1), rotation_deg: turn * 180 / Math.PI, scale },
    label: `${count(entities)} aligned: moved ${ctx.length(dist(s1, d1))}, turned ${(turn * 180 / Math.PI).toFixed(3)}°${scale === 1 ? '' : `, scaled by ${scale.toFixed(6)}`}`,
  };
  yield* propose(ctx, plan, second ? `The second point ends ${ctx.length(dist(add(d1, mul(sub(rotate(second[0], s1, turn), s1), scale)), second[1]))} from its destination.` : '');
}
