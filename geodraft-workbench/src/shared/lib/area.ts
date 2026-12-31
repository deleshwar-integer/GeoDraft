import type { Point2 } from './geo-math';

/** Outlines that do not overlap, in any flat coordinates. The last point of each joins its first. */
export type Outlines = readonly (readonly Readonly<Point2>[])[];

export function insideArea(area: Outlines, [x, y]: Readonly<Point2>): boolean {
  let inside = false;
  for (const ring of area) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[j];
      if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
    }
  }
  return inside;
}

const side = ([ax, ay]: Readonly<Point2>, [bx, by]: Readonly<Point2>, [px, py]: Readonly<Point2>) => (bx - ax) * (py - ay) - (by - ay) * (px - ax);
export const segmentsCross = (a: Readonly<Point2>, b: Readonly<Point2>, c: Readonly<Point2>, d: Readonly<Point2>) =>
  side(a, b, c) > 0 !== side(a, b, d) > 0 && side(c, d, a) > 0 !== side(c, d, b) > 0;

/** Whether any part of a line is in the area. */
export function touchesArea(area: Outlines, line: readonly Readonly<Point2>[]): boolean {
  return line.some(point => insideArea(area, point))
    || line.some((point, i) => i > 0 && area.some(ring => ring.some((corner, k) => segmentsCross(line[i - 1], point, ring[k ? k - 1 : ring.length - 1], corner))));
}

/** A line before and after an edit. Null on the side where it does not exist. The same points mean that something else about it changed. */
export interface LineEdit {
  before: readonly Readonly<Point2>[] | null;
  after: readonly Readonly<Point2>[] | null;
}

/**
 * Whether an edit changes anything outside an area. A line may cross the edge: then its points outside have to stay.
 * They may move to another line, as when a line is cut in two or joined.
 */
export function changesOutside(area: Outlines, edits: readonly LineEdit[]): boolean {
  const outside = (side: keyof LineEdit) => new Set(edits.flatMap(edit => edit.before === edit.after ? [] : (edit[side] ?? []).filter(point => !insideArea(area, point)).map(String)));
  const before = outside('before'), after = outside('after');
  return before.size !== after.size || [...before].some(point => !after.has(point))
    || edits.some(edit => edit.before && edit.before === edit.after && !touchesArea(area, edit.before));
}
