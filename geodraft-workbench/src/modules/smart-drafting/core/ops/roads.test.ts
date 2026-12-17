import { describe, expect, it } from 'vitest';
import { arc, node, pointAt, type ArcElement } from '../geometry/element';
import { flatten, pathFromPoints, pathLength, pathNodes, pathOf, type Path } from '../geometry/path';
import { dist, type Vec } from '../geometry/vec';
import { densifyCurve, fitArc, fitCurve, simplifyPath } from './curves';
import { offsetPath } from './offset';
import { atBend, crossSection, shiftTogether, widthOf, widthProfile } from './roads';

const HALF = 3.048; // half of a 20 ft road
const offset = (path: Path, d: number) => {
  const result = offsetPath(path, d);
  if (!result.ok) throw new Error(result.reason);
  return result.value;
};
/** A road that runs straight, bends on a 60 m radius, and runs straight again. The edges have different vertices. */
const centre = pathOf([
  ...pathFromPoints([[0, 0], [100, 0]]).els, arc(node([100, 0]), node([160, 60]), [100, 60], Math.PI / 2), ...pathFromPoints([[160, 60], [160, 160]]).els,
]);
const left = pathFromPoints(flatten(offset(centre, HALF), 0.002)), right = pathFromPoints(flatten(offset(centre, -HALF), 0.0005));

describe('road cross-sections', () => {
  it('measures the width square to the road, in the curve too', () => {
    expect(pathNodes(left).length).not.toBe(pathNodes(right).length);
    for (const station of [20, 105, 150, 190, 250]) expect(widthOf(crossSection(centre, station, [left, right]))).toBeCloseTo(2 * HALF, 2);
  });

  it('interpolates a verified width between field measurements', () => {
    const verified = widthProfile([centre], [{ widthM: 6, at: [0, 1] }, { widthM: 8, at: [100, -1] }]);
    expect(verified(centre, 50)).toBeCloseTo(7, 6);
    expect(verified(centre, 200)).toBe(8);
    expect(widthProfile([centre], [{ widthM: 6.1 }])(centre, 50)).toBe(6.1);
    expect(widthProfile([centre], [{ widthM: 6.1, at: [0, 500] }])(centre, 50)).toBeNull();
  });

  it('carries a verified width on through the parts of a centreline that was cut at a junction', () => {
    const first = pathFromPoints([[0, 0], [48, 0]]), second = pathFromPoints([[100, 0], [52, 0]]), elsewhere = pathFromPoints([[0, 300], [50, 300]]);
    const verified = widthProfile([first, second, elsewhere], [{ widthM: 6, at: [0, 0] }, { widthM: 8, at: [100, 0] }]);
    expect(verified(first, 48)).toBeCloseTo(6.96, 6);
    expect(verified(second, 25)).toBeCloseTo(7.5, 6);
    expect(verified(elsewhere, 10)).toBeNull();
  });

  it('does not read a width across a bend', () => {
    const bent = pathFromPoints([[0, 0], [60, 0], [120, 22]]);
    const section = (station: number) => ({ station, p: [0, 0] as Vec, normal: [0, 1] as Vec, left: HALF, right: HALF });
    expect([40, 59, 61, 80].map(station => atBend(bent, section(station)))).toEqual([false, true, true, false]);
  });
});

describe('paired shift', () => {
  it('moves both edges and the centreline 2 ft and keeps the 20 ft width', () => {
    const shift = { from: 0, to: pathLength(centre), taper: 0, offset: 0.6096 };
    const [c, l, r] = shiftTogether(centre, [centre, left, right], shift);
    expect((c.els[1] as ArcElement).kind).toBe('arc');
    expect((c.els[1] as ArcElement).r).toBeCloseTo(60 - 0.6096, 2);
    for (const station of [5, 80, 130, 170, 240]) {
      const section = crossSection(c, station, [l, r]);
      expect(section.left).toBeCloseTo(HALF, 2);
      expect(section.right).toBeCloseTo(HALF, 2);
    }
    expect(dist(pathNodes(l)[0].p, pathNodes(left)[0].p)).toBeCloseTo(0.6096, 4);
  });

  it('fades out at the ends and leaves the rest exactly as it was', () => {
    const shift = { from: 40, to: 60, taper: 20, offset: 0.5 };
    const [l, r] = shiftTogether(centre, [left, right], shift);
    const before = new Set(pathNodes(left)), untouched = pathNodes(l).filter(n => before.has(n));
    expect(untouched.length).toBe(pathNodes(left).length);
    for (const station of [25, 30, 50, 70, 100, 200]) {
      expect(widthOf(crossSection(centre, station, [l, r]))).toBeCloseTo(2 * HALF, 2);
    }
    expect(crossSection(centre, 50, [l, r]).left).toBeCloseTo(HALF + 0.5, 4);
    expect(crossSection(centre, 19, [l, r]).left).toBeCloseTo(HALF, 4);
  });
});

describe('curve fitting', () => {
  const circle = Array.from({ length: 12 }, (_, i): Vec => [50 * Math.sin(i * 0.1), 50 - 50 * Math.cos(i * 0.1)]);

  it('finds the arc that noisy vertices lie on', () => {
    const noisy = circle.map(([x, y], i): Vec => [x, y + (i % 3 - 1) * 0.02 * Math.min(i, 11 - i)]);
    noisy[0] = circle[0]; noisy[11] = circle[11];
    const { el, worst } = fitArc(noisy.map(p => node(p)));
    expect((el as ArcElement).r).toBeGreaterThan(48);
    expect((el as ArcElement).r).toBeLessThan(52);
    expect(worst).toBeLessThan(0.15);
    expect((fitArc(circle.map(p => node(p))).el as ArcElement).r).toBeCloseTo(50, 3);
    expect((fitArc(circle.map(([x, y]) => node([x, -y]))).el as ArcElement).c[1]).toBeCloseTo(-50, 3);
  });

  it('replaces only the chosen range', () => {
    const path = pathFromPoints([[-40, 0], ...circle, [90, 60]]);
    const result = fitCurve(path, 1, 12, 0.05);
    if (!result.ok) throw new Error(result.reason);
    expect(result.value.arcs).toBe(1);
    const nodes = pathNodes(result.value.path), old = pathNodes(path);
    expect(nodes).toHaveLength(4);
    expect([nodes[0], nodes[1], nodes[2], nodes[3]]).toEqual([old[0], old[1], old[12], old[13]]);
  });

  it('refuses vertices that are not a curve', () => {
    const zigzag = pathFromPoints(Array.from({ length: 20 }, (_, i): Vec => [i * 3, i % 2 * 4]));
    expect(fitCurve(zigzag, 0, 19, 0.05).ok).toBe(false);
  });

  it('removes redundant vertices but keeps fixed ones and corners', () => {
    const path = pathFromPoints([[0, 0], [5, 0.001], [10, 0], [20, 0], [20, 10], [20, 20]]);
    expect(pathNodes(simplifyPath(path, 0.01).path).map(n => n.p)).toEqual([[0, 0], [20, 0], [20, 20]]);
    expect(simplifyPath(path, 0.01, new Set([2])).removed).toBe(2);
  });

  it('adds vertices on the true curve and moves none', () => {
    const coarse = pathFromPoints([0, 3, 6, 9].map(i => circle[i]));
    const { path, added } = densifyCurve(coarse, 0, 3, 0.02);
    expect(added).toBeGreaterThan(5);
    for (const n of pathNodes(path)) expect(dist(n.p, [0, 50])).toBeCloseTo(50, 3);
    const kept = new Set(pathNodes(path));
    expect(pathNodes(coarse).every(n => kept.has(n))).toBe(true);
    const corner = pathFromPoints([[0, 0], [10, 0], [10, 10]]);
    expect(densifyCurve(corner, 0, 2, 0.02).added).toBe(0);
  });

  it('ends a fitted arc on the original vertices', () => {
    const { el } = fitArc(circle.map(p => node(p)));
    expect(pointAt(el, 1)).toBe(el.b.p);
  });
});
