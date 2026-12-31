import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../../shared/types/geo';
import { Drawing, LOCKED_VERTICES, type SourceLine } from '../drawing';
import { workFrame } from '../geo/work-frame';
import { arc, node } from '../geometry/element';
import { pathFromPoints, pathNodes, pathOf, subPath } from '../geometry/path';
import type { Vec } from '../geometry/vec';
import { shiftTogether } from '../ops/roads';
import { moveNodes } from '../ops/vertices';
import { checkPlan, DEFAULT_RULES, type RuleContext } from './check';
import type { Change, EditPlan } from './plan';

const frame = workFrame([-87.9, 42.4]);
const stored = (points: Vec[]): LngLat[] => points.map(p => frame.toLngLat(p));
const HALF = 3.048;
const source = (id: string, layer: string, points: Vec[], properties: Record<string, unknown> = {}): SourceLine => ({ id, layer, points: stored(points), properties });
const road = (points: Vec[], id: string, layer: string) => source(id, layer, points, { road: 'West Elm Lane' });

function context(lines: SourceLine[], change: Partial<RuleContext> = {}): RuleContext {
  return {
    drawing: new Drawing(frame, lines), settings: DEFAULT_RULES, lockedLayers: new Set(),
    verifiedWidths: [{ key: 'west Elm Lane', kind: 'BOC', widthM: 6.096, source: 'field survey' }],
    length: metres => `${(metres / 0.3048).toFixed(2)} ft`, ...change,
  };
}
const street = [
  road([[0, 0], [100, 0]], 'c', 'plat_boc_centerlines'), road([[0, HALF], [50, HALF], [100, HALF]], 'l', 'plat_boc_edges'),
  road([[0, -HALF], [40, -HALF], [100, -HALF]], 'r', 'plat_boc_edges'),
];
const plan = (changes: Change[], extra: Partial<EditPlan> = {}): EditPlan => ({ operation: 'TEST', label: 'Test', changes, ...extra });
const rules = (p: EditPlan, c: RuleContext) => checkPlan(p, c).problems.map(problem => `${problem.rule}:${problem.mode}`);

describe('rules', () => {
  it('blocks moving one edge of a road with a verified width', () => {
    const c = context(street), left = c.drawing.get('l')!;
    const verdict = checkPlan(plan([{ type: 'set', id: 'l', path: moveNodes(left.path, [0, 1, 2], ([x, y]) => [x, y + 0.6096]) }]), c);
    expect(verdict.blocked).toBe(true);
    expect(verdict.problems[0].message).toContain('from 20.00 ft to 22.00 ft');
    expect(verdict.impact.widths[0]).toMatchObject({ road: 'West Elm Lane', kind: 'BOC' });
  });

  it('allows the paired shift of both edges and the centreline', () => {
    const c = context(street), ids = ['c', 'l', 'r'], centre = c.drawing.get('c')!.path;
    const paths = shiftTogether(centre, ids.map(id => c.drawing.get(id)!.path), { from: 0, to: 100, taper: 0, offset: 0.6096 });
    const verdict = checkPlan(plan(ids.map((id, i) => ({ type: 'set', id, path: paths[i] })), { correction: true }), c);
    expect(verdict).toMatchObject({ blocked: false, problems: [] });
    expect(verdict.impact).toMatchObject({ linesChanged: 3, verticesChanged: 8, widths: [] });
    expect(verdict.impact.maxDisplacementM).toBeCloseTo(0.6096, 5);
  });

  it('allows a single edge to move towards the verified width', () => {
    const wide = [street[0], road([[0, HALF + 0.5], [100, HALF + 0.5]], 'l', 'plat_boc_edges'), street[2]];
    const c = context(wide), left = c.drawing.get('l')!;
    expect(rules(plan([{ type: 'set', id: 'l', path: moveNodes(left.path, [0, 1], ([x, y]) => [x, y - 0.5]) }]), c)).toEqual([]);
  });

  it('protects locked layers and locked vertices', () => {
    const points: Vec[] = [[0, 0], [10, 0], [20, 5]], line = source('a', 'observed_road_edges', points);
    const locked = { ...line, properties: { [LOCKED_VERTICES]: [line.points[1]] } };
    const move = (index: number): Change => ({ type: 'set', id: 'a', path: moveNodes(new Drawing(frame, [locked]).get('a')!.path, [index], ([x, y]) => [x, y + 1]) });
    expect(rules(plan([move(1)]), context([locked]))).toEqual(['locked-vertex:block']);
    expect(rules(plan([move(2)]), context([locked]))).toEqual([]);
    expect(rules(plan([{ type: 'remove', id: 'a' }]), context([locked]))).toEqual(['locked-vertex:block']);
    expect(rules(plan([move(2)]), context([locked], { lockedLayers: new Set(['observed_road_edges']) }))).toEqual(['locked-layer:block']);
  });

  it('keeps buildings closed and never removes the DA boundary', () => {
    const corners: Vec[] = [[0, 0], [10, 0], [10, 8], [0, 8], [0, 0]];
    const c = context([source('b', 'engineering_buildings', corners), source('da', 'boundary', corners)]), open = pathFromPoints([[0, 0], [10, 0], [10, 8]]);
    expect(rules(plan([{ type: 'set', id: 'b', path: open }]), c)).toContain('closed-outline:block');
    expect(rules(plan([{ type: 'remove', id: 'da' }]), c)).toContain('closed-outline:block');
    expect(rules(plan([{ type: 'remove', id: 'b' }]), c)).toEqual([]);
  });

  it('limits corrections but not free drafting', () => {
    const c = context([source('a', 'observed_road_edges', [[0, 0], [10, 0]])]);
    const path = moveNodes(c.drawing.get('a')!.path, [1], ([x, y]) => [x, y + 4]);
    expect(rules(plan([{ type: 'set', id: 'a', path }]), c)).toEqual([]);
    expect(rules(plan([{ type: 'set', id: 'a', path }], { correction: true }), c)).toEqual(['max-displacement:block']);
  });

  it('refuses new self-crossings, tiny segments, tiny arcs and stray coordinates', () => {
    const c = context([source('a', 'observed_road_edges', [[0, 0], [10, 0], [10, 10], [5, 10]])]);
    const path = moveNodes(c.drawing.get('a')!.path, [3], () => [5, -5]);
    expect(rules(plan([{ type: 'set', id: 'a', path }]), c)).toEqual(['self-crossing:block', 'perpendicular:warn']);
    const add = (points: Vec[]): Change => ({ type: 'add', layer: 'observed_road_edges', properties: {}, path: pathFromPoints(points) });
    expect(rules(plan([add([[0, 0], [0.005, 0]])]), c)).toEqual(['min-segment:block']);
    expect(rules(plan([add([[0, 0], [5e6, 0]])]), c)).toEqual(['coordinates:block']);
    const tiny = pathOf([arc(node([0.1, 0]), node([0, 0.1]), [0, 0], Math.PI / 2)]);
    expect(rules(plan([{ type: 'add', layer: 'x', properties: {}, path: tiny }]), c)).toEqual(['valid-radius:block']);
  });

  it('keeps vertices outside the correction area exactly as they were', () => {
    const c = context([source('a', 'observed_road_edges', [[0, 0], [10, 0], [20, 0], [60, 0]])]);
    const region = { minX: 5, minY: -5, maxX: 25, maxY: 5 }, { path } = c.drawing.get('a')!;
    expect(rules(plan([{ type: 'set', id: 'a', path: moveNodes(path, [1, 2], ([x, y]) => [x, y + 1]) }], { region }), c)).toEqual([]);
    expect(rules(plan([{ type: 'set', id: 'a', path: moveNodes(path, [3], ([x, y]) => [x, y + 0.001]) }], { region }), c)).toEqual(['outside-region:block']);
  });

  it('keeps edits in the locked section, whatever rules are turned off', () => {
    const section = { name: 'North', area: [[[-5, -5], [15, -5], [15, 5], [-5, 5]] as Vec[]] };
    const c = context([source('a', 'observed_road_edges', [[0, 0], [10, 0], [20, 0], [60, 0]]), source('far', 'x', [[50, 9], [60, 9]])], { section });
    const { path } = c.drawing.get('a')!, move = (index: number): Change => ({ type: 'set', id: 'a', path: moveNodes(path, [index], ([x, y]) => [x, y + 1]) });
    expect(rules(plan([move(1)]), c)).toEqual([]);
    expect(checkPlan(plan([move(2)]), c)).toMatchObject({ blocked: true, problems: [{ rule: 'section', message: expect.stringContaining('“North”') }] });
    // Broken in two inside: the part outside goes to the new line as it is.
    const rest = subPath(path, 0.6, path.els.length);
    expect(rules(plan([{ type: 'set', id: 'a', path: subPath(path, 0, 0.5) }, { type: 'add', layer: 'observed_road_edges', path: rest, properties: {} }]), c)).toEqual([]);
    expect(rules(plan([{ type: 'remove', id: 'a' }]), c)).toEqual(['section:block']);
    expect(rules(plan([{ type: 'set', id: 'a', properties: { note: 1 } }]), c)).toEqual([]);
    expect(rules(plan([{ type: 'set', id: 'far', properties: { note: 1 } }]), c)).toEqual(['section:block']);
  });

  it('warns about broken joints, square corners and smooth joins', () => {
    const square = source('a', 'x', [[0, 0], [10, 0], [10, 10]]), other = source('b', 'x', [[10, 10], [30, 10]]);
    const c = context([square, other]);
    const path = moveNodes(c.drawing.get('a')!.path, [2], () => [13, 12]);
    expect(rules(plan([{ type: 'set', id: 'a', path }]), c)).toEqual(['joined-ends:warn', 'perpendicular:warn']);
    const moved = moveNodes(c.drawing.get('b')!.path, [0], () => [13, 12]);
    expect(rules(plan([{ type: 'set', id: 'a', path }, { type: 'set', id: 'b', path: moved }]), c)).toEqual(['perpendicular:warn']);
  });

  it('lets soft rules be turned off but not the fixed ones', () => {
    const settings = { ...DEFAULT_RULES, modes: { 'verified-width': 'off', 'locked-layer': 'off' } as const };
    const c = context(street, { settings, lockedLayers: new Set(['plat_boc_edges']) }), left = c.drawing.get('l')!;
    const path = moveNodes(left.path, pathNodes(left.path).keys(), ([x, y]) => [x, y + 1]);
    expect(rules(plan([{ type: 'set', id: 'l', path }]), c)).toEqual(['locked-layer:block']);
  });
});
