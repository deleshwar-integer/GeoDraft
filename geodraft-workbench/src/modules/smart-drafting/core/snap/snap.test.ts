import { describe, expect, it } from 'vitest';
import { Drawing, type SourceLine } from '../drawing';
import { workFrame } from '../geo/work-frame';
import { arc, node } from '../geometry/element';
import { circlePath, encodePath, pathFromPoints, pathOf, type Path } from '../geometry/path';
import type { Vec } from '../geometry/vec';
import { acquire, aidCursor, snapCandidates, snapTo, type SnapMode, type SnapRequest } from './snap';

const frame = workFrame([-87.9, 42.4]);
function source(id: string, path: Path, layer = 'a'): SourceLine {
  const { points, arcs } = encodePath(path, frame);
  return { id, layer, points, properties: { corner_fit_arcs: arcs } };
}
const road = pathFromPoints([[0, 0], [20, 0]]), side = pathFromPoints([[15, -10], [15, 10]]);
const quarter = pathOf([arc(node([50, 0]), node([40, 10]), [40, 0], Math.PI / 2)]);
const house = pathFromPoints([[60, 0], [70, 0], [70, 8], [60, 8]], true);
const drawing = new Drawing(frame, [source('road', road), source('side', side, 'b'), source('curve', quarter), source('house', house),
  source('p', pathFromPoints([[100, 0], [110, 0]])), source('q', pathFromPoints([[116, 5], [116, 15]]))]);

const request = (cursor: Vec, modes: SnapMode[], extra: Partial<SnapRequest> = {}): SnapRequest =>
  ({ cursor, pixel: 0.1, aperturePx: 12, modes: new Set(modes), drawing, accept: () => true, ...extra });
const at = (cursor: Vec, modes: SnapMode[], extra?: Partial<SnapRequest>) => {
  const snap = snapTo(request(cursor, modes, extra));
  return snap && { kind: snap.kind, p: snap.p.map(v => Math.round(v * 1e4) / 1e4 + 0) };
};

describe('snap modes', () => {
  it.each<[SnapMode, Vec, Vec, Partial<SnapRequest>?]>([
    ['END', [0.5, 0.4], [0, 0]],
    ['MID', [10.6, 0.5], [10, 0]],
    ['INT', [15.5, 0.6], [15, 0]],
    ['CEN', [40.3, 0.3], [40, 0]],
    ['CEN', [47.2, 7.2], [40, 0]],
    ['QUA', [49.8, 0.7], [50, 0]],
    ['GCEN', [65, 0.3], [65, 4]],
    ['PER', [7.4, 0.5], [7, 0], { from: [7, 9] }],
    ['NEA', [4, 0.8], [4, 0]],
    ['NOD', [30.5, 30.5], [30, 30], { points: [{ id: 'c1', p: [30, 30], kind: 'node', label: 'Checkpoint 1' }] }],
    ['INS', [30.5, 30.5], [30, 30], { points: [{ id: 't1', p: [30, 30], kind: 'insertion', label: 'Label' }] }],
  ])('%s from %s', (mode, cursor, expected, extra) => {
    expect(at(cursor, [mode], extra)).toEqual({ kind: mode, p: expected });
  });

  it('finds the tangent point on an arc from the last point', () => {
    const snap = snapTo(request([49.7, 2.2], ['TAN'], { from: [50.5, -2] }))!;
    expect(snap.kind).toBe('TAN');
    const radius = [snap.p[0] - 40, snap.p[1]], travel = [snap.p[0] - 50.5, snap.p[1] + 2];
    expect(Math.hypot(...radius)).toBeCloseTo(10, 4);
    expect(radius[0] * travel[0] + radius[1] * travel[1]).toBeCloseTo(0, 3);
  });

  it('marks an apparent intersection as not really there', () => {
    const close = new Drawing(frame, [source('p', pathFromPoints([[0, 0], [9, 0]])), source('q', pathFromPoints([[10, 1], [10, 9]]))]);
    const [snap] = snapCandidates(request([9.6, 0.5], ['INT', 'APP'], { drawing: close }));
    expect(snap).toMatchObject({ kind: 'APP', visual: true });
    expect(snap.p[0]).toBeCloseTo(10, 5);
    expect(snap.p[1]).toBeCloseTo(0, 5);
  });

  it('follows extension, parallel and tracking lines from an acquired point', () => {
    const acquired = [acquire(drawing, [110, 0], () => true)];
    expect(at([125, 0.4], ['EXT'], { acquired })).toEqual({ kind: 'EXT', p: [125, 0] });
    expect(at([105, 0.4], ['EXT'], { acquired })).toBeNull();
    expect(at([130, 20.5], ['PAR'], { acquired, from: [120, 20] })).toEqual({ kind: 'PAR', p: [130, 20] });
    expect(at([110.3, 30], [], { acquired, trackAngles: [0, Math.PI / 2] })).toEqual({ kind: 'TRACK', p: [110, 30] });
    const both = [...acquired, acquire(drawing, [116, 5], () => true)];
    expect(at([115.6, 0.4], ['EXT'], { acquired: both })).toEqual({ kind: 'EXT', p: [116, 0] });
  });
});

describe('choosing a snap', () => {
  const all: SnapMode[] = ['END', 'MID', 'INT', 'NEA', 'PER'];

  it('prefers a vertex to a nearer place on the line', () => {
    expect(at([0.9, 0.05], all)).toMatchObject({ kind: 'END' });
    expect(at([3, 0.05], all)).toMatchObject({ kind: 'NEA' });
  });

  it('prefers an endpoint to a nearer checkpoint that was only calculated, but not to a surveyed one', () => {
    const near = (computed: boolean) => at([0.5, 0.4], ['END', 'NOD'], { points: [{ id: 'c', p: [0.5, 0.5], kind: 'node', label: 'Checkpoint', computed }] });
    expect(near(true)).toEqual({ kind: 'END', p: [0, 0] });
    expect(near(false)).toEqual({ kind: 'NOD', p: [0.5, 0.5] });
  });

  it('gives the same answer every time and in any line order', () => {
    const reversed = new Drawing(frame, [...drawing.all()].map(entity => entity.source).reverse());
    const cursor: Vec = [15.2, 0.3];
    expect(snapCandidates(request(cursor, all, { drawing: reversed })).map(snap => snap.key)).toEqual(snapCandidates(request(cursor, all)).map(snap => snap.key));
  });

  it('holds on to the current snap until another is clearly closer', () => {
    const points = [{ id: 'a', p: [0, 50] as Vec, kind: 'node' as const, label: 'A' }, { id: 'b', p: [1, 50] as Vec, kind: 'node' as const, label: 'B' }];
    const previous = snapTo(request([0.4, 50], ['NOD'], { points }));
    expect(previous!.label).toBe('A');
    expect(snapTo(request([0.6, 50], ['NOD'], { points, previous }))!.label).toBe('A');
    expect(snapTo(request([0.6, 50], ['NOD'], { points }))!.label).toBe('B');
    expect(snapTo(request([0.9, 50], ['NOD'], { points, previous }))!.label).toBe('B');
  });

  it('scales the aperture with the zoom, not with the ground', () => {
    expect(at([2, 0], ['END'])).toBeNull();
    expect(at([2, 0], ['END'], { pixel: 0.5 })).toMatchObject({ kind: 'END' });
  });

  it('leaves out hidden layers and the line being edited', () => {
    expect(at([15.1, 9.8], ['END'], { accept: entity => entity.layer !== 'b' })).toBeNull();
    expect(at([0.2, 0], ['END'], { exclude: new Set(['road']) })).toBeNull();
  });

  it('returns the exact stored coordinate of a vertex', () => {
    const snap = snapTo(request([0.2, 0.2], ['END']))!;
    expect(snap.ll).toBe(drawing.get('road')!.source.points[0]);
  });

  it('snaps to reference lines that are not in the drawing', () => {
    const references = new Drawing(frame, [source('survey', pathFromPoints([[0, 80], [20, 80]]))]);
    expect(at([0.3, 80.2], ['END'], { references })).toEqual({ kind: 'END', p: [0, 80] });
  });

  it('is quick on a large drawing', () => {
    const many = new Drawing(frame, Array.from({ length: 3000 }, (_, i) =>
      source(`l${i}`, pathFromPoints(Array.from({ length: 20 }, (_, k): Vec => [k * 10, i * 4])))));
    const start = performance.now();
    for (let i = 0; i < 200; i++) snapTo(request([i % 190, i * 3 % 900], all, { drawing: many }));
    expect((performance.now() - start) / 200).toBeLessThan(5);
  });
});

describe('cursor aids', () => {
  const off = { ortho: false, polarStep: null, grid: null };

  it('locks to the axes, to polar angles and to the grid', () => {
    expect(aidCursor([10, 3], [0, 0], 0.1, { ...off, ortho: true }).p).toEqual([10, 0]);
    expect(aidCursor([3, -9], [0, 0], 0.1, { ...off, ortho: true }).p).toEqual([0, -9]);
    const polar = aidCursor([10, 9.6], [0, 0], 0.1, { ...off, polarStep: Math.PI / 4 });
    expect(polar.angle).toBeCloseTo(Math.PI / 4, 9);
    expect(polar.p[0]).toBeCloseTo(polar.p[1], 9);
    expect(aidCursor([10, 4], [0, 0], 0.1, { ...off, polarStep: Math.PI / 4 }).angle).toBeNull();
    expect(aidCursor([10.4, 4.7], undefined, 0.1, { ...off, grid: { spacing: 1, origin: [0.5, 0] } }).p).toEqual([10.5, 5]);
  });
});
