import { arc, arcThrough, circleThrough, line, node, tangentAt, type Element, type Node } from '../geometry/element';
import { circlePath, pathOf, type Path } from '../geometry/path';
import { add, angleOf, cross, dist, dot, lerp, mul, perp, polar, positive, sub, type Vec } from '../geometry/vec';
import { arcBetween } from '../ops/vertices';
import { apply, drafted, option, type CommandContext, type Input, type Preview, type Run } from './prompt';

const show = (...paths: Path[]): Preview => ({ paths: paths.map(path => ({ path, style: 'new' })) });
const single = (el: Element): Path => ({ els: [el], closed: false });

function add1(ctx: CommandContext, operation: string, label: string, paths: Path[]) {
  return apply(ctx, { operation, label, changes: paths.map(path => ({ type: 'add', layer: ctx.layer, path, properties: drafted(operation) })) });
}

export function* drawLine(ctx: CommandContext): Run {
  const points: Node[] = [];
  let closed = false;
  for (;;) {
    const last = points.at(-1);
    const input = yield {
      state: last ? 'next-point' : 'first-point', text: last ? 'Specify next point' : 'Specify first point', accepts: ['point'], base: last?.p,
      options: [...(points.length > 2 ? [option('Close')] : []), ...(last ? [option('Undo')] : [])],
      preview: cursor => show(...pairs(cursor ? [...points, cursor.at] : points)),
    };
    if (input.kind === 'point') {
      if (!last || dist(last.p, input.at.p) > 0) points.push(input.at);
    } else if (input.kind === 'enter') {
      // As in AutoCAD, Enter at the first prompt carries on from the last point placed.
      if (last || !ctx.lastPoint) break;
      points.push(ctx.lastPoint);
    } else if (input.kind === 'option' && input.key === 'U') points.pop();
    else if (input.kind === 'option' && input.key === 'C') { closed = true; break; }
  }
  if (points.length < 2) return;
  const paths = pairs(closed ? [...points, points[0]] : points);
  add1(ctx, 'LINE', `${paths.length} ${paths.length === 1 ? 'line' : 'lines'} drawn`, paths);
}

const pairs = (points: readonly Node[]) => points.slice(1).map((point, i) => single(line(points[i], point)));

export function* drawPolyline(ctx: CommandContext): Run {
  let start: Node | null = null, els: Element[] = [], curved = false, via: Vec | null = null, closed = false;
  const next = (from: Node, to: Node): Element => {
    if (!curved) return line(from, to);
    if (via) return arcThrough(from, via, to);
    // Leave in the direction the last piece arrived, so the curve is smooth.
    const last = els.at(-1), direction = last ? tangentAt(last, 1) : ([1, 0] as Vec), chord = sub(to.p, from.p);
    return arcBetween(from, to, 2 * Math.atan2(cross(direction, chord), dot(direction, chord)));
  };
  for (;;) {
    const from: Node | null = els.at(-1)?.b ?? start;
    const input: Input = yield {
      state: !from ? 'first-point' : curved ? via ? 'arc-end' : 'arc-next' : 'next-point',
      text: !from ? 'Specify start point' : curved ? via ? 'Specify end point of arc' : 'Specify endpoint of arc' : 'Specify next point',
      accepts: ['point'], base: from?.p,
      options: from ? [curved ? option('Line') : option('Arc'), ...(curved && !via ? [option('Second')] : []),
        ...(els.length > 1 ? [option('Close')] : []), option('Undo')] : [],
      preview: cursor => cursor && from && dist(from.p, cursor.at.p) > 0 ? show(pathOf([...els, next(from, cursor.at)])) : show(pathOf(els)),
    };
    if (input.kind === 'enter') break;
    if (input.kind === 'point') {
      if (!from) start = input.at;
      else if (dist(from.p, input.at.p) > 0) { els = [...els, next(from, input.at)]; via = null; }
      continue;
    }
    if (input.kind !== 'option' || !from) continue;
    if (input.key === 'A' || input.key === 'L') { curved = input.key === 'A'; via = null; }
    if (input.key === 'U') { if (els.length) els = els.slice(0, -1); else start = null; }
    if (input.key === 'S') {
      const second: Input = yield { state: 'arc-second', text: 'Specify second point on arc', accepts: ['point'], base: from.p };
      if (second.kind === 'point') via = second.at.p;
    }
    if (input.key === 'C') { els = [...els, next(from, els[0].a)]; closed = true; break; }
  }
  if (els.length) add1(ctx, 'PLINE', `Polyline drawn, ${els.length} ${els.length === 1 ? 'segment' : 'segments'}`, [pathOf(els, closed)]);
}

export function* drawArc(ctx: CommandContext): Run {
  const first = yield { state: 'start', text: 'Specify start point of arc', accepts: ['point'], options: [option('Center')] };
  if (first.kind === 'option') {
    const centre = yield { state: 'center', text: 'Specify center point of arc', accepts: ['point'] };
    if (centre.kind !== 'point') return;
    const start = yield { state: 'center-start', text: 'Specify start point of arc', accepts: ['point'], base: centre.at.p };
    if (start.kind === 'point') yield* arcAround(ctx, start.at, centre.at.p);
    return;
  }
  if (first.kind !== 'point') return;
  const a = first.at;
  const second = yield { state: 'second', text: 'Specify second point of arc', accepts: ['point'], options: [option('Center'), option('End')], base: a.p };
  if (second.kind === 'option' && second.key === 'C') {
    const centre = yield { state: 'center', text: 'Specify center point of arc', accepts: ['point'], base: a.p };
    if (centre.kind === 'point') yield* arcAround(ctx, a, centre.at.p);
    return;
  }
  if (second.kind === 'option') {
    const end = yield { state: 'end', text: 'Specify end point of arc', accepts: ['point'], base: a.p };
    if (end.kind === 'point') yield* arcWithRadius(ctx, a, end.at);
    return;
  }
  if (second.kind !== 'point') return;
  const via = second.at.p;
  const end = yield {
    state: 'end', text: 'Specify end point of arc', accepts: ['point'], base: via,
    preview: cursor => cursor && show(single(arcThrough(a, via, cursor.at))),
  };
  if (end.kind === 'point') finishArc(ctx, arcThrough(a, via, end.at));
}

function finishArc(ctx: CommandContext, el: Element) {
  if (el.kind === 'line') ctx.say('These three points are in a straight line, so no arc goes through them.', 'error');
  else add1(ctx, 'ARC', `Arc drawn, radius ${ctx.length(el.r)}`, [single(el)]);
}

/** Counter-clockwise from the start, as AutoCAD draws it. */
function* arcAround(ctx: CommandContext, a: Node, c: Vec): Run {
  const r = dist(a.p, c), from = angleOf(sub(a.p, c));
  const to = (p: Vec) => { const angle = angleOf(sub(p, c)); return arc(a, node(add(c, polar(angle, r))), c, positive(angle - from)); };
  const end = yield {
    state: 'center-end', text: 'Specify end point of arc', accepts: ['point', 'number'], quantity: 'angle', base: c,
    preview: cursor => cursor && show(single(to(cursor.at.p))),
  };
  if (end.kind === 'point') finishArc(ctx, to(end.at.p));
  if (end.kind === 'number' && end.value) finishArc(ctx, arc(a, node(add(c, polar(from + end.value, r))), c, end.value));
}

function* arcWithRadius(ctx: CommandContext, a: Node, b: Node): Run {
  const chord = dist(a.p, b.p), middle = lerp(a.p, b.p, 0.5);
  const input = yield {
    state: 'radius', text: 'Specify radius of arc, or a point it goes through', accepts: ['number', 'point'], quantity: 'length', base: middle,
    preview: cursor => cursor && show(single(arcThrough(a, cursor.at.p, b))),
  };
  if (input.kind === 'point') return finishArc(ctx, arcThrough(a, input.at.p, b));
  if (input.kind !== 'number') return;
  if (Math.abs(input.value) < chord / 2) {
    ctx.say(`The radius must be at least half the distance between the ends, ${ctx.length(chord / 2)}.`, 'error');
    return;
  }
  // A negative radius gives the larger arc, as in AutoCAD.
  const small = 2 * Math.asin(chord / 2 / Math.abs(input.value));
  finishArc(ctx, arcBetween(a, b, input.value < 0 ? 2 * Math.PI - small : small));
}

export function* drawCircle(ctx: CommandContext): Run {
  const finish = (c: Vec, r: number) => r > 0 && add1(ctx, 'CIRCLE', `Circle drawn, radius ${ctx.length(r)}`, [circlePath(c, r)]);
  const first = yield { state: 'center', text: 'Specify center point for circle', accepts: ['point'], options: [{ key: '3P', name: '3P' }, { key: '2P', name: '2P' }] };
  if (first.kind === 'option') {
    const points: Vec[] = [], wanted = first.key === '3P' ? 3 : 2;
    const through = (all: Vec[]) => all.length < 2 ? null : wanted === 2 ? { c: lerp(all[0], all[1], 0.5), r: dist(all[0], all[1]) / 2 } : circleThrough(all[0], all[1], all[2] ?? all[1]);
    while (points.length < wanted) {
      const input = yield {
        state: `point-${points.length + 1}`, text: `Specify point ${points.length + 1} on circle`, accepts: ['point'], base: points.at(-1),
        preview: cursor => { const circle = cursor && points.length === wanted - 1 ? through([...points, cursor.at.p]) : null; return circle && show(circlePath(circle.c, circle.r)); },
      };
      if (input.kind !== 'point') return;
      points.push(input.at.p);
    }
    const circle = through(points);
    if (circle) finish(circle.c, circle.r);
    else ctx.say('These points are in a straight line, so no circle goes through them.', 'error');
    return;
  }
  if (first.kind !== 'point') return;
  const c = first.at.p;
  let diameter = false;
  for (;;) {
    const input = yield {
      state: 'radius', text: `Specify ${diameter ? 'diameter' : 'radius'} of circle`, accepts: ['number', 'point'], quantity: 'length', base: c,
      options: diameter ? [] : [option('Diameter')], preview: cursor => cursor && show(circlePath(c, Math.max(1e-6, dist(c, cursor.at.p)))),
    };
    if (input.kind === 'option') { diameter = true; continue; }
    if (input.kind === 'number') finish(c, diameter ? input.value / 2 : input.value);
    if (input.kind === 'point') finish(c, dist(c, input.at.p));
    return;
  }
}

/** Corner points of a dimension: the measured points, and the same points moved out to the dimension line. */
export function dimensionLine(a: Vec, b: Vec, through: Vec): [Vec, Vec] {
  const along = mul(sub(b, a), 1 / dist(a, b)), out = mul(perp(along), dot(sub(through, a), perp(along)));
  return [add(a, out), add(b, out)];
}
