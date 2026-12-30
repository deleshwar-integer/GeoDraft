import { describe, expect, it } from 'vitest';
import type { LngLat } from '../../../../shared/types/geo';
import { workFrame } from '../geo/work-frame';
import { arc, arcThrough, node, quadrantParam, pointAt, type ArcElement } from './element';
import {
  centroid, circlePath, closePath, closestOnPath, decodePath, encodePath, pathCrossings, pathFromPoints, pathLength, pathNodes,
  selfCrossings, signedArea, subPath,
} from './path';

const frame = workFrame([-87.9, 42.4]);
const ll = (x: number, y: number) => frame.toLngLat([x, y]);

describe('stored form', () => {
  it('gives back the same coordinates when nothing changed', () => {
    const points: LngLat[] = [[-87.9000000123, 42.4], [-87.8991, 42.40012345678901], [-87.89, 42.401]];
    expect(encodePath(decodePath(points, {}, frame), frame).points).toEqual(points);
  });

  it('keeps an arc an arc through storage', () => {
    const el = arcThrough(node([0, 0]), [7.0710678, 2.9289322], node([10, 10])) as ArcElement;
    const { points, arcs } = encodePath({ els: [el], closed: false }, frame);
    expect(arcs).toHaveLength(1);
    const back = decodePath(points, { corner_fit_arcs: arcs }, frame);
    expect(back.els).toHaveLength(1);
    const read = back.els[0] as ArcElement;
    expect(read.kind).toBe('arc');
    expect(read.r).toBeCloseTo(10, 5);
    expect(read.sweep).toBeCloseTo(Math.PI / 2, 6);
    expect(encodePath(back, frame)).toEqual({ points, arcs });
  });

  it('reads a closed outline and lists its first vertex once', () => {
    const square = [ll(0, 0), ll(10, 0), ll(10, 10), ll(0, 10)];
    const path = decodePath([...square, square[0]], {}, frame);
    expect(path.closed).toBe(true);
    expect(pathNodes(path)).toHaveLength(4);
    expect(encodePath(path, frame).points).toEqual([...square, square[0]]);
  });

  it('keeps a circle closed and round', () => {
    const { points, arcs } = encodePath(circlePath([5, 5], 3), frame);
    const back = decodePath(points, { corner_fit_arcs: arcs }, frame);
    expect(back.closed).toBe(true);
    expect(back.els.map(el => el.kind)).toEqual(['arc', 'arc']);
    expect(pathLength(back)).toBeCloseTo(6 * Math.PI, 5);
  });
});

describe('measuring', () => {
  it('finds length, area and centre of a circle', () => {
    const circle = circlePath([5, -3], 4);
    expect(pathLength(circle)).toBeCloseTo(8 * Math.PI, 10);
    expect(signedArea(circle)).toBeCloseTo(16 * Math.PI, 10);
    expect(centroid(circle)![0]).toBeCloseTo(5, 6);
  });

  it('finds the closest place, beyond the ends too', () => {
    const path = pathFromPoints([[0, 0], [10, 0], [10, 10]]);
    expect(closestOnPath(path, [4, 3])).toMatchObject({ el: 0, t: 0.4, distance: 3 });
    expect(closestOnPath(path, [-5, 0])!.p).toEqual([0, 0]);
    const quarter = arc(node([10, 0]), node([0, 10]), [0, 0], Math.PI / 2);
    expect(closestOnPath({ els: [quarter], closed: false }, [0, -20])!.p).toEqual([10, 0]);
    expect(closestOnPath({ els: [quarter], closed: false }, [20, 20])!.distance).toBeCloseTo(Math.hypot(20, 20) - 10, 9);
  });

  it('knows where an arc passes the quarters of its circle', () => {
    const el = arc(node([10, 0]), node([-10, 0]), [0, 0], Math.PI);
    expect(pointAt(el, quadrantParam(el, 1)!)[1]).toBeCloseTo(10, 9);
    expect(quadrantParam(el, 3)).toBeNull();
  });
});

describe('crossings', () => {
  it('reports a crossing at a shared vertex once', () => {
    const hits = pathCrossings(pathFromPoints([[0, 0], [5, 0], [10, 0]]), pathFromPoints([[5, -5], [5, 5]]));
    expect(hits).toHaveLength(1);
    expect(hits[0].p[0]).toBeCloseTo(5, 9);
  });

  it('ignores joints and finds real self-crossings', () => {
    expect(selfCrossings(closePath(pathFromPoints([[0, 0], [10, 0], [10, 10], [0, 10]])))).toEqual([]);
    expect(selfCrossings(circlePath([0, 0], 5))).toEqual([]);
    expect(selfCrossings(pathFromPoints([[0, 0], [10, 0], [10, 10], [5, -5]]))).toHaveLength(1);
    expect(selfCrossings(pathFromPoints([[0, 0], [10, 0], [4, 0]])).length).toBeGreaterThan(0);
  });

  it('cuts a piece out of a closed outline through its start', () => {
    const square = closePath(pathFromPoints([[0, 0], [10, 0], [10, 10], [0, 10]]));
    const part = subPath(square, 3.5, 0.5);
    expect(pathLength(part)).toBeCloseTo(10, 9);
    expect(pathNodes(part).map(n => n.p)).toEqual([[0, 5], [0, 0], [5, 0]]);
  });
});
