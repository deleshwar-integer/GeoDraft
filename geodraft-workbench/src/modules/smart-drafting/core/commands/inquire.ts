import { unionBox } from '../drawing';
import { pathFromNodes, pathFromPoints, pathLength, pathOf, signedArea, type Path } from '../geometry/path';
import { line, node, type Node } from '../geometry/element';
import { formatAngle } from '../geo/units';
import { add, angleOf, dist, dot, lerp, mul, perp, sub, type Vec } from '../geometry/vec';
import { apply, askObject, askObjects, drafted, option, type CommandContext, type Input, type Prompt, type Run } from './prompt';

const two = (a: Vec, b: Vec): Path => pathOf([line(node(a), node(b))]);

/** Distance between two points, with the difference along each axis. Multiple adds up a whole route. */
export function* distance(ctx: CommandContext): Run {
  const points: Vec[] = [];
  let multiple = false;
  const total = (all: readonly Vec[]) => all.slice(1).reduce((sum, p, i) => sum + dist(all[i], p), 0);
  for (;;) {
    const last = points.at(-1);
    const input: Input = yield {
      state: last ? 'next-point' : 'first-point', text: last ? 'Specify next point' : 'Specify first point', accepts: ['point'], base: last,
      options: last && !multiple ? [option('Multiple points')] : [],
      preview: cursor => {
        const all = cursor ? [...points, cursor.at.p] : points;
        return all.length < 2 ? null : { paths: [{ path: pathFromPoints(all), style: 'guide' }], labels: [{ p: lerp(all.at(-2)!, all.at(-1)!, 0.5), text: ctx.length(total(all)) }] };
      },
    };
    if (input.kind === 'option') { multiple = true; continue; }
    if (input.kind !== 'point') break;
    points.push(input.at.p);
    if (!multiple && points.length === 2) break;
  }
  if (points.length < 2) return;
  const d = sub(points[points.length - 1], points[points.length - 2]);
  ctx.say(points.length === 2
    ? `Distance ${ctx.length(total(points))}, angle ${formatAngle(angleOf(d))}, ΔX ${ctx.length(d[0])}, ΔY ${ctx.length(d[1])}` : `Total distance ${ctx.length(total(points))} over ${points.length - 1} segments`, 'result');
}

export function* area(ctx: CommandContext): Run {
  const report = (path: Path) => ctx.say(`Area ${ctx.area(Math.abs(signedArea(path)))}, perimeter ${ctx.length(pathLength(path))}`, 'result');
  const points: Node[] = [];
  for (;;) {
    const input: Input = yield {
      state: points.length ? 'next-point' : 'first-point', text: points.length ? 'Specify next corner, or Enter for the area' : 'Specify first corner', accepts: ['point'],
      base: points.at(-1)?.p, options: points.length ? [] : [option('Object')],
      preview: cursor => {
        const all = [...points, ...(cursor ? [cursor.at] : [])].map(n => n.p);
        return all.length < 3 ? { paths: [{ path: pathFromPoints(all), style: 'guide' }] }
          : { paths: [{ path: pathFromPoints(all, true), style: 'guide' }], labels: [{ p: all[0], text: ctx.area(Math.abs(signedArea(pathFromPoints(all, true)))) }] };
      },
    };
    if (input.kind === 'point') { points.push(input.at); continue; }
    if (input.kind === 'option') {
      const pick = yield* askObject(ctx, { state: 'object', text: 'Select a closed outline', accept: entity => ctx.visible(entity) && entity.path.closed });
      if (pick && 'entity' in pick) report(pick.entity.path);
      return;
    }
    break;
  }
  if (points.length >= 3) report(pathFromPoints(points.map(n => n.p), true));
  else if (points.length) ctx.say('An area needs at least three corners.', 'error');
}

export function* identify(ctx: CommandContext): Run {
  const input = yield { state: 'point', text: 'Specify point', accepts: ['point'] };
  if (input.kind !== 'point') return;
  const [lng, lat] = input.at.ll ?? ctx.frame.toLngLat(input.at.p);
  ctx.say(`${ctx.position(input.at.p)}, latitude ${lat.toFixed(8)}, longitude ${lng.toFixed(8)}`, 'result');
}

export const DIMENSION_LAYER = 'drafted_dimensions';

/** Corner points of a dimension: the measured points, and the same points moved out to the dimension line. */
function dimensionLine(a: Vec, b: Vec, through: Vec): [Vec, Vec] {
  const along = mul(sub(b, a), 1 / dist(a, b)), out = mul(perp(along), dot(sub(through, a), perp(along)));
  return [add(a, out), add(b, out)];
}

export function* alignedDimension(ctx: CommandContext): Run {
  const first = yield { state: 'first-origin', text: 'Specify first extension line origin, or Enter to select an object', accepts: ['point'] };
  let a: Node, b: Node;
  if (first.kind === 'point') {
    const second = yield {
      state: 'second-origin', text: 'Specify second extension line origin', accepts: ['point'], base: first.at.p,
      preview: cursor => cursor && { paths: [{ path: two(first.at.p, cursor.at.p), style: 'guide' }] },
    };
    if (second.kind !== 'point') return;
    [a, b] = [first.at, second.at];
  } else {
    const pick = yield* askObject(ctx, { state: 'object', text: 'Select a segment to dimension', accept: entity => ctx.visible(entity) });
    if (!pick || !('entity' in pick)) return;
    ({ a, b } = pick.entity.path.els[pick.el]);
  }
  const size = dist(a.p, b.p);
  if (size < 1e-6) { ctx.say('The two points must be apart.', 'error'); return; }
  const place = yield {
    state: 'line-location', text: `Specify dimension line location, ${ctx.length(size)}`, accepts: ['point'],
    preview: cursor => {
      if (!cursor) return null;
      const [p, q] = dimensionLine(a.p, b.p, cursor.at.p);
      return { paths: [two(a.p, p), two(p, q), two(q, b.p)].map(path => ({ path, style: 'new' })), labels: [{ p: lerp(p, q, 0.5), text: ctx.length(size) }] };
    },
  };
  if (place.kind !== 'point') return;
  const [p, q] = dimensionLine(a.p, b.p, place.at.p);
  // Stored as the measured points with the dimension line between them, so the number can be worked out again.
  apply(ctx, {
    operation: 'DIMALIGNED', label: `Dimension ${ctx.length(size)}`,
    changes: [{ type: 'add', layer: DIMENSION_LAYER, path: pathFromNodes(dist(a.p, p) < 0.05 ? [a, b] : [a, node(p), node(q), b]), properties: { ...drafted('DIMALIGNED'), measured_m: size } }],
  });
}

export function* zoom(ctx: CommandContext): Run {
  const corner: Prompt = {
    state: 'first-corner', text: 'Specify corner of window', accepts: ['point'],
    options: [option('All'), option('Extents'), option('Window'), option('Object'), option('Previous'), option('In'), option('oUt')], fallback: 'All',
  };
  let first = yield corner;
  // A window is what the prompt asks for already. The option is there because engineers type Z, W.
  while (first.kind === 'option' && first.key === 'W') first = yield { ...corner, options: undefined, fallback: undefined };
  if (first.kind === 'point') {
    const a = first.at.p, box = (b: Vec) => unionBox([{ minX: a[0], minY: a[1], maxX: a[0], maxY: a[1] }, { minX: b[0], minY: b[1], maxX: b[0], maxY: b[1] }]);
    const second = yield {
      state: 'opposite-corner', text: 'Specify opposite corner', accepts: ['point'],
      preview: cursor => cursor && { paths: [{ path: pathFromPoints([a, [cursor.at.p[0], a[1]], cursor.at.p, [a[0], cursor.at.p[1]]], true), style: 'guide' }] },
    };
    if (second.kind === 'point') ctx.host.zoom(box(second.at.p));
    return;
  }
  const key = first.kind === 'option' ? first.key : 'A';
  if (key === 'I' || key === 'U') ctx.host.zoom(key === 'I' ? 'in' : 'out');
  else if (key === 'P') ctx.host.zoom('previous');
  else if (key === 'O') {
    const entities = yield* askObjects(ctx, 'Select objects', entity => ctx.visible(entity)), box = ctx.drawing.bounds(entities.map(entity => entity.id));
    if (entities.length && box) ctx.host.zoom(box);
  } else {
    const box = ctx.drawing.bounds();
    if (box) ctx.host.zoom(box);
  }
}

export function* regenerate(ctx: CommandContext): Run { ctx.host.regenerate(); ctx.say('Display refreshed.'); }
export function* layers(ctx: CommandContext): Run { ctx.say(ctx.host.toggleLayers() ? 'Layers shown.' : 'Layers hidden.'); }
export function* undo(ctx: CommandContext): Run { const label = ctx.host.undo(); ctx.say(label ? `Undone: ${label}` : 'Nothing to undo.'); }
export function* redo(ctx: CommandContext): Run { const label = ctx.host.redo(); ctx.say(label ? `Redone: ${label}` : 'Nothing to redo.'); }
export function* save(ctx: CommandContext): Run { ctx.say(ctx.host.save() ? 'Edits saved.' : 'There is nothing new to save.'); }
export function* saveAs(ctx: CommandContext): Run { ctx.say(ctx.host.saveAs() ? 'Name the copy.' : 'This drawing cannot be copied. You need edit access to its project.'); }
export function* checkpoint(ctx: CommandContext): Run { ctx.say(ctx.host.makeCheckpoint() ? 'Name the checkpoint.' : 'You cannot make a checkpoint here. You need edit access to the project of this drawing.'); }
export function* section(ctx: CommandContext): Run { ctx.say(ctx.host.showSections() ? 'Choose a section, or make one.' : 'There are no sections on this server.'); }
export function* note(ctx: CommandContext): Run { ctx.say(ctx.host.writeNote() ? 'Write the note.' : 'There are no notes on this server.'); }
export function* references(ctx: CommandContext): Run { ctx.say(ctx.host.showReferences() ? 'Attach a drawing, or change one that is shown.' : 'There are no references on this server.'); }
export function* open(ctx: CommandContext): Run { ctx.say(ctx.host.openDrawings() ? 'Choose a drawing.' : 'There is no list of drawings on this server.'); }
export function* analyze(ctx: CommandContext): Run {
  ctx.say(ctx.selection.length ? `Analysing ${ctx.selection.length} selected lines.` : 'Analysing the visible area.');
  ctx.host.analyze(ctx.selection);
}
