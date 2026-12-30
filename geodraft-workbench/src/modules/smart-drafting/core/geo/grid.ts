import type { Vec } from '../geometry/vec';
import type { DrawingFrame } from './drawing-frame';
import { fromMetres } from './units';

/** The next round step (1, 2 or 5 times a power of ten) that is not smaller than `least`. */
export function niceStep(least: number) {
  const power = 10 ** Math.floor(Math.log10(least));
  return [1, 2, 5].map(lead => lead * power).find(step => step >= least * (1 - 1e-9)) ?? 10 * power;
}

/** Multiples of `step` between two values. They are counted, not added up, so they stay exact far from zero. */
export function multiples(from: number, to: number, step: number) {
  const first = Math.ceil(from / step), count = Math.floor(to / step) - first + 1;
  return Array.from({ length: Math.max(0, count) }, (_, i) => (first + i) * step);
}

/** Grid spacing in drawing units. The setting is kept in metres, so 10 ft comes back as 9.99998 US survey feet and is rounded. */
export const spacingInUnits = (spacingM: number, frame: DrawingFrame) => Math.max(0.001, Math.round(fromMetres(spacingM, frame.unit) * 1000) / 1000);

/** The nearest place whose drawing X and Y are multiples of the spacing, or null outside the verified area. */
export function nearestGridPoint(p: Vec, spacingM: number, frame: DrawingFrame): Vec | null {
  const xy = frame.toDrawing(p), step = spacingInUnits(spacingM, frame);
  return xy && frame.toWork([Math.round(xy[0] / step) * step, Math.round(xy[1] / step) * step]);
}

/**
 * A thin line as whole pixels: runs of [x, y, width, height]. The drawing's axes are turned a fraction of a degree against
 * the screen, and a line smoothed over two pixels looks blurred there.
 */
export function pixelRuns([x0, y0]: Vec, [x1, y1]: Vec): [number, number, number, number][] {
  const upright = Math.abs(y1 - y0) >= Math.abs(x1 - x0), [a0, b0, a1, b1] = upright ? [y0, x0, y1, x1] : [x0, y0, x1, y1];
  const [from, to, side, slope] = a0 <= a1 ? [a0, a1, b0, (b1 - b0) / (a1 - a0 || 1)] : [a1, a0, b1, (b0 - b1) / (a0 - a1)];
  const first = Math.floor(side), last = Math.floor(side + slope * (to - from)), turn = Math.sign(last - first), runs: [number, number, number, number][] = [];
  let start = Math.floor(from);
  for (let at = first; ; at += turn) {
    // Where the line leaves this column or row for the next one.
    const end = at === last ? Math.ceil(to) : Math.round(from + ((turn > 0 ? at + 1 : at) - side) / slope);
    if (end > start) runs.push(upright ? [at, start, 1, end - start] : [start, at, end - start, 1]);
    start = Math.max(start, end);
    if (at === last) return runs;
  }
}

export interface Plane { toDrawing(p: Vec): Vec; toWork(p: Vec): Vec }

/**
 * The drawing's X and Y as a flat plane, for showing the grid. It goes on outside the verified area, where the frame itself
 * gives no position. It is only for display: the frame stays the one that measures.
 */
export function displayPlane(frame: DrawingFrame): Plane | null {
  const D = 10, o = frame.toDrawing([0, 0]), x = frame.toDrawing([D, 0]), y = frame.toDrawing([0, D]);
  if (!o || !x || !y) return null;
  const a = (x[0] - o[0]) / D, b = (y[0] - o[0]) / D, c = (x[1] - o[1]) / D, d = (y[1] - o[1]) / D, det = a * d - b * c;
  return {
    toDrawing: ([px, py]) => [o[0] + a * px + b * py, o[1] + c * px + d * py],
    toWork: ([dx, dy]) => { const u = dx - o[0], v = dy - o[1]; return [(d * u - b * v) / det, (a * v - c * u) / det]; },
  };
}
