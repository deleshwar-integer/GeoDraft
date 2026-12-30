import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../../shared/types/geo';
import { workFrame } from '../geo/work-frame';
import { arc, elementLength, node, tangentAt, type ArcElement } from '../geometry/element';
import { circlePath, closePath, closestOnPath, decodePath, encodePath, flatten, pathFromPoints, pathLength, pathNodes, type Path } from '../geometry/path';
import { dist, dot, type Vec } from '../geometry/vec';
import { breakPath, extendPath, joinPaths, trimPath } from './cutting';
import { applyCut, chamferCorner, cornerSides, filletAll, filletCorner, filletSide, largestRadius, solveChamfer, solveFillet } from './fillet';
import { offsetPath, sideOf } from './offset';
import type { Result } from './result';
import { bendElement, deform, deleteNode, insertNode, moveNodes } from './vertices';

const value = <T,>(result: Result<T>): T => {
  if (!result.ok) throw new Error(result.reason);
  return result.value;
};
const points = (path: Path) => pathNodes(path).map(n => n.p.map(v => Math.round(v * 1e6) / 1e6 + 0));

describe('vertex edits', () => {
  const frame = workFrame([-87.9, 42.4]);
  const stored: LngLat[] = [[-87.9, 42.4], [-87.8995, 42.40001], [-87.899, 42.40003], [-87.8985, 42.40002]];

  it('moves one vertex and leaves every other coordinate exactly as stored', () => {
    const next = encodePath(moveNodes(decodePath(stored, {}, frame), [1], ([x, y]) => [x, y + 2]), frame).points;
    expect(next[1]).not.toEqual(stored[1]);
    expect([next[0], next[2], next[3]]).toEqual([stored[0], stored[2], stored[3]]);
  });

  it('inserts without changing the shape and deletes back to it', () => {
    const path = pathFromPoints([[0, 0], [10, 0], [10, 10]]), more = insertNode(path, 0.25);
    expect(points(more)).toEqual([[0, 0], [2.5, 0], [10, 0], [10, 10]]);
    expect(points(value(deleteNode(more, 1)))).toEqual(points(path));
    expect(deleteNode(pathFromPoints([[0, 0], [1, 0]]), 0).ok).toBe(false);
  });

  it.each([0, 1, 2, 3, 4])('deletes corner %i of a closed outline', index => {
    const corners: Vec[] = [[0, 0], [10, 0], [12, 5], [10, 10], [0, 10]];
    const next = value(deleteNode(closePath(pathFromPoints(corners)), index));
    expect(next.closed).toBe(true);
    const sorted = (list: number[][]) => list.map(String).sort();
    expect(sorted(points(next))).toEqual(sorted(corners.filter((_, i) => i !== index)));
  });

  it('keeps the turn of an arc when its end moves', () => {
    const path: Path = { els: [arc(node([10, 0]), node([0, 10]), [0, 0], Math.PI / 2)], closed: false };
    const moved = moveNodes(path, [1], () => [0, 12]).els[0] as ArcElement;
    expect(moved.sweep).toBeCloseTo(Math.PI / 2, 12);
    expect(dist(moved.c, [0, 12])).toBeCloseTo(moved.r, 9);
  });

  it('bends a straight piece through a point', () => {
    const el = bendElement(pathFromPoints([[0, 0], [10, 0]]), 0, [5, 5]).els[0] as ArcElement;
    expect(el.r).toBeCloseTo(5, 9);
    expect(elementLength(el)).toBeCloseTo(5 * Math.PI, 9);
  });

  it('fades a movement by distance and stops at anchors', () => {
    const path = pathFromPoints([[0, 0], [10, 0], [11, 0], [20, 0], [30, 0], [60, 0]]);
    const { path: next, weights } = deform(path, [3], [0, 4], { influenceM: 25, falloff: 'linear', anchors: new Set([1]) });
    // Vertex 1 is an anchor 10 m away, so vertex 2 at 9 m gets a tenth of the movement.
    expect(weights.get(2)).toBeCloseTo(0.1, 9);
    expect(weights.get(4)).toBeCloseTo(0.6, 9);
    expect([...weights.keys()].sort()).toEqual([2, 3, 4]);
    expect(points(next)).toEqual([[0, 0], [10, 0], [11, 0.4], [20, 4], [30, 2.4], [60, 0]]);
  });

  it('moves no more vertices than allowed', () => {
    const path = pathFromPoints([[0, 0], [10, 0], [20, 0], [30, 0], [40, 0]]);
    const { weights } = deform(path, [2], [0, 1], { influenceM: 100, falloff: 'smooth', maxVertices: 1 });
    expect([...weights.keys()].sort()).toEqual([1, 2, 3]);
  });
});

describe('offset', () => {
  it('mitres corners and keeps the distance', () => {
    expect(points(value(offsetPath(pathFromPoints([[0, 0], [10, 0], [10, 10]]), 2)))).toEqual([[0, 2], [8, 2], [8, 10]]);
    expect(points(value(offsetPath(pathFromPoints([[0, 0], [10, 0], [10, 10]]), -2)))).toEqual([[0, -2], [12, -2], [12, 10]]);
  });

  it('keeps arcs concentric', () => {
    const path: Path = { closed: false, els: [...pathFromPoints([[10, -20], [10, 0]]).els, arc(node([10, 0]), node([0, 10]), [0, 0], Math.PI / 2)] };
    const next = value(offsetPath(path, -3));
    expect((next.els[1] as ArcElement).r).toBeCloseTo(13, 9);
    expect((next.els[1] as ArcElement).c).toEqual([0, 0]);
    for (const p of flatten(next)) expect(closestOnPath(path, p)!.distance).toBeCloseTo(3, 4);
  });

  it('offsets a closed outline both ways and refuses to swallow it', () => {
    const square = closePath(pathFromPoints([[0, 0], [10, 0], [10, 10], [0, 10]]));
    expect(pathLength(value(offsetPath(square, 1)))).toBeCloseTo(32, 9);
    expect(pathLength(value(offsetPath(square, -1)))).toBeCloseTo(48, 9);
    expect(offsetPath(square, 6).ok).toBe(false);
    expect(offsetPath(circlePath([0, 0], 5), 6).ok).toBe(false);
    expect((value(offsetPath(circlePath([0, 0], 5), -1)).els[0] as ArcElement).r).toBeCloseTo(6, 9);
  });

  it('drops a short piece on the inside of a bend', () => {
    const next = value(offsetPath(pathFromPoints([[0, 0], [20, 0], [20.5, 0.5], [20.5, 20]]), 4));
    expect(points(next)).toEqual([[0, 4], [16.5, 4], [16.5, 20]]);
  });

  it('knows the side of a position', () => {
    const path = pathFromPoints([[0, 0], [10, 0], [10, 10]]);
    expect(sideOf(path, [5, 1])).toBe(1);
    expect(sideOf(path, [12, -2])).toBe(-1);
  });
});

/** Every joint of the path must be smooth. */
function expectSmooth(path: Path) {
  for (let i = 1; i < path.els.length; i++) expect(dot(tangentAt(path.els[i - 1], 1), tangentAt(path.els[i], 0))).toBeCloseTo(1, 9);
}

describe('fillet', () => {
  it('rounds a right angle: tangent points are one radius from the corner', () => {
    const next = value(filletCorner(pathFromPoints([[0, 0], [20, 0], [20, 20]]), 0, 5));
    expect(points(next)).toEqual([[0, 0], [15, 0], [20, 5], [20, 20]]);
    expect(next.els[1]).toMatchObject({ kind: 'arc', r: 5 });
    expectSmooth(next);
  });

  it.each([30, 75, 120, 160])('is tangent at a %s degree turn', degrees => {
    const turn = degrees * Math.PI / 180, far: Vec = [40 + 40 * Math.cos(turn), 40 * Math.sin(turn)];
    const next = value(filletCorner(pathFromPoints([[0, 0], [40, 0], far]), 0, 3));
    expectSmooth(next);
    expect(next.els[0].b.p[0]).toBeCloseTo(40 - 3 * Math.tan(turn / 2), 9);
  });

  it('refuses a radius that does not fit and finds the largest that does', () => {
    const path = pathFromPoints([[0, 0], [10, 0], [10, 6]]);
    expect(filletCorner(path, 0, 8).ok).toBe(false);
    expect(largestRadius(...value(cornerSides(path, 0)))).toBeCloseTo(6, 2);
  });

  it('joins two separate lines that do not touch', () => {
    const a = pathFromPoints([[0, 0], [10, 0]]), b = pathFromPoints([[20, 10], [20, 30]]);
    const solved = value(solveFillet(filletSide(a, 0, [2, 0]), filletSide(b, 0, [20, 25]), 4));
    expect(solved.arc!.a.p[0]).toBeCloseTo(16, 9);
    expect(solved.arc!.b.p[1]).toBeCloseTo(4, 9);
    expect(points(applyCut(a, 0, solved.first))).toEqual([[0, 0], [16, 0]]);
    expect(points(applyCut(b, 0, solved.second))).toEqual([[20, 4], [20, 30]]);
  });

  it('keeps the side that was picked when the lines cross', () => {
    const a = pathFromPoints([[-20, 0], [20, 0]]), b = pathFromPoints([[0, -20], [0, 20]]);
    for (const [sx, sy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
      const { arc: round } = value(solveFillet(filletSide(a, 0, [15 * sx, 0]), filletSide(b, 0, [0, 15 * sy]), 3));
      expect(round!.c.map(v => Math.round(v))).toEqual([3 * sx, 3 * sy]);
    }
  });

  it('makes a sharp corner with radius zero', () => {
    const a = pathFromPoints([[0, 0], [10, 0]]), b = pathFromPoints([[20, 10], [20, 30]]);
    const solved = value(solveFillet(filletSide(a, 0, [2, 0]), filletSide(b, 0, [20, 25]), 0));
    expect(points(applyCut(a, 0, solved.first))).toEqual([[0, 0], [20, 0]]);
    expect(points(applyCut(b, 0, solved.second))).toEqual([[20, 0], [20, 30]]);
    const parallel = pathFromPoints([[0, 5], [10, 5]]);
    expect(solveFillet(filletSide(a, 0, [2, 0]), filletSide(parallel, 0, [2, 5]), 0).ok).toBe(false);
  });

  it('is tangent between a line and an arc, and between two arcs', () => {
    const curve: Path = { els: [arc(node([30, 0]), node([0, 30]), [0, 0], Math.PI / 2)], closed: false };
    const straight = pathFromPoints([[10, 5], [60, 5]]);
    const other: Path = { els: [arc(node([45, 20]), node([15, 20]), [30, 20], Math.PI)], closed: false };
    for (const [first, pickA, pick, r] of [[straight, [55, 5], [5, 29.58], 4], [other, [44, 24], [29.5, 5], 3]] as [Path, Vec, Vec, number][]) {
      const solved = value(solveFillet(filletSide(first, 0, pickA), filletSide(curve, 0, pick), r)), round = solved.arc!;
      expect(dist(round.a.p, round.c)).toBeCloseTo(r, 6);
      expect(dist(round.b.p, round.c)).toBeCloseTo(r, 6);
      const direction = tangentAt(round, 1), end = round.b.p;
      expect(Math.hypot(...end)).toBeCloseTo(30, 6);
      expect(Math.abs(direction[0] * end[0] + direction[1] * end[1]) / 30).toBeLessThan(1e-6);
    }
  });

  it('rounds every corner of a closed outline', () => {
    const square = closePath(pathFromPoints([[0, 0], [10, 0], [10, 10], [0, 10]]));
    const result = filletAll(square, 2);
    expect(result).toMatchObject({ rounded: 4, skipped: 0 });
    expect(pathLength(result.path)).toBeCloseTo(4 * 6 + 4 * Math.PI, 9);
    expectSmooth(result.path);
  });

  it('cuts a straight bevel on a corner and between separate lines', () => {
    expect(points(value(chamferCorner(pathFromPoints([[0, 0], [10, 0], [10, 10]]), 0, 2, 3)))).toEqual([[0, 0], [8, 0], [10, 3], [10, 10]]);
    const a = pathFromPoints([[0, 0], [10, 0]]), b = pathFromPoints([[20, 10], [20, 30]]);
    expect(value(solveChamfer(filletSide(a, 0, [2, 0]), filletSide(b, 0, [20, 25]), 2, 3)).bevel).toEqual([[18, 0], [20, 3]]);
    expect(solveChamfer(filletSide(a, 0, [2, 0]), filletSide(b, 0, [20, 25]), 25, 3).ok).toBe(false);
  });
});

describe('cutting and joining', () => {
  const road = pathFromPoints([[0, 0], [30, 0]]);
  const cutters = [pathFromPoints([[10, -5], [10, 5]]), pathFromPoints([[20, -5], [20, 5]])];

  it('trims the middle or an end', () => {
    expect(value(trimPath(road, 0.5, cutters)).map(points)).toEqual([[[0, 0], [10, 0]], [[20, 0], [30, 0]]]);
    expect(value(trimPath(road, 0.9, cutters)).map(points)).toEqual([[[0, 0], [20, 0]]]);
    expect(trimPath(road, 0.5, []).ok).toBe(false);
  });

  it('trims a circle between two crossings', () => {
    const [left] = value(trimPath(circlePath([0, 0], 5), 0.5, [pathFromPoints([[-9, 0], [9, 0]])]));
    expect(pathLength(left)).toBeCloseTo(5 * Math.PI, 6);
    for (const p of flatten(left)) expect(p[1]).toBeLessThan(1e-6);
  });

  it('extends a line and an arc to a boundary', () => {
    const wall = pathFromPoints([[40, -50], [40, 50]]);
    const grown = value(extendPath(road, false, [wall]));
    expect(points(grown.path)).toEqual([[0, 0], [40, 0]]);
    expect(grown.added).toBeCloseTo(10, 9);
    expect(extendPath(road, true, [wall]).ok).toBe(false);
    const eighth: Path = { els: [arc(node([10, 0]), node([Math.SQRT1_2 * 10, Math.SQRT1_2 * 10]), [0, 0], Math.PI / 4)], closed: false };
    const round = value(extendPath(eighth, false, [pathFromPoints([[0, 0], [0, 20]])]));
    expect((round.path.els[0] as ArcElement).sweep).toBeCloseTo(Math.PI / 2, 9);
  });

  it('breaks at one point and between two', () => {
    expect(value(breakPath(road, 0.5, 0.5)).map(points)).toEqual([[[0, 0], [15, 0]], [[15, 0], [30, 0]]]);
    expect(value(breakPath(road, 0.5, 0.8)).map(points)).toEqual([[[0, 0], [15, 0]], [[24, 0], [30, 0]]]);
  });

  it('joins touching lines in any direction and bridges a gap only when asked', () => {
    const a = pathFromPoints([[0, 0], [10, 0]]), b = pathFromPoints([[20, 0], [10, 0]]), c = pathFromPoints([[21, 0], [30, 0]]);
    expect(points(value(joinPaths([a, b])).path)).toEqual([[0, 0], [10, 0], [20, 0]]);
    expect(joinPaths([a, c]).ok).toBe(false);
    const bridged = value(joinPaths([a, b, c], 1.5));
    expect(bridged.bridged).toBe(1);
    expect(points(bridged.path)).toEqual([[0, 0], [10, 0], [20, 0], [21, 0], [30, 0]]);
  });

  it('closes a loop', () => {
    const result = value(joinPaths([pathFromPoints([[0, 0], [10, 0], [10, 10]]), pathFromPoints([[0, 0], [0, 10], [10, 10]])]));
    expect(result.path.closed).toBe(true);
    expect(pathLength(result.path)).toBeCloseTo(40, 9);
  });
});
