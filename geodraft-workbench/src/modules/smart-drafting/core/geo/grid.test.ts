import { describe, expect, it } from 'vitest';
import type { DrawingFrame } from './drawing-frame';
import { displayPlane, multiples, nearestGridPoint, niceStep, pixelRuns, spacingInUnits } from './grid';
import { UNITS } from './units';

const FT = UNITS['US survey foot'].metres, cos = Math.cos(0.01), sin = Math.sin(0.01);
/** A State Plane like grid: US survey feet, far from zero, turned a little, and valid for 1 km. */
const frame: DrawingFrame = {
  crs: { id: 'TEST', name: 'Test' }, unit: 'US survey foot', maxErrorM: 0,
  toDrawing: ([x, y]) => Math.max(Math.abs(x), Math.abs(y)) > 1000 ? null : [1100003.7 + (x * cos - y * sin) / FT, 2098001.2 + (x * sin + y * cos) / FT],
  toWork: ([dx, dy]) => { const u = (dx - 1100003.7) * FT, v = (dy - 2098001.2) * FT; return [u * cos + v * sin, v * cos - u * sin]; },
};

describe('drawing grid', () => {
  it('chooses round steps', () => {
    expect([0.03, 0.7, 1, 1.1, 3, 6, 40, 700].map(niceStep).map(step => Number(step.toPrecision(3)))).toEqual([0.05, 1, 1, 2, 5, 10, 50, 1000]);
    expect(multiples(-11, 21, 10)).toEqual([-10, 0, 10, 20]);
    expect(multiples(11, 19, 10)).toEqual([]);
  });

  it('draws a line as whole pixels without gaps, in either direction', () => {
    expect(pixelRuns([10.4, 0], [10.4, 100])).toEqual([[10, 0, 1, 100]]);
    const down = pixelRuns([10.5, 0], [13.5, 90]);
    expect(down).toEqual([[10, 0, 1, 15], [11, 15, 1, 30], [12, 45, 1, 30], [13, 75, 1, 15]]);
    expect(pixelRuns([13.5, 90], [10.5, 0])).toEqual(down);
    expect(pixelRuns([0, 5.5], [100, 4.5])).toEqual([[0, 5, 50, 1], [50, 4, 50, 1]]);
  });

  it('snaps to whole drawing coordinates, not to steps from the middle of the project', () => {
    expect(spacingInUnits(3.048, frame)).toBe(10);
    const [x, y] = frame.toDrawing(nearestGridPoint([123.4, -56.7], 3.048, frame)!)!;
    expect(x / 10).toBeCloseTo(Math.round(x / 10), 6);
    expect(y / 10).toBeCloseTo(Math.round(y / 10), 6);
    expect(nearestGridPoint([5000, 0], 3.048, frame)).toBeNull();
  });

  it('shows the same X and Y as the frame, also where the frame ends', () => {
    const plane = displayPlane(frame)!, inside = plane.toDrawing([400, -300]), exact = frame.toDrawing([400, -300])!;
    expect(inside[0]).toBeCloseTo(exact[0], 4);
    expect(inside[1]).toBeCloseTo(exact[1], 4);
    const back = plane.toWork(plane.toDrawing([5000, 7000]));
    expect(back[0]).toBeCloseTo(5000, 5);
    expect(back[1]).toBeCloseTo(7000, 5);
  });
});
