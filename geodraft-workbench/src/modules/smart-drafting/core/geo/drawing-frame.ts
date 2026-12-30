import type { Vec } from '../geometry/vec';
import { isDrawingUnit, type DrawingUnit } from './units';

/** Coefficients of a two-variable polynomial, ordered 1, x, y, x², xy, y², x³ and so on. */
type Polynomial = readonly number[];

/**
 * How the engine describes the run's drawing coordinates. The engine fits the mapping with pyproj over the project
 * area, checks it on points it did not fit, and reports the largest error it found.
 */
export interface DrawingFrameData {
  crs: { id: string; name: string };
  unit: string;
  /** Half the width of the fitted square, in metres. Coordinates outside it are not trusted. */
  reach_m: number;
  degree: number;
  centre_xy: [number, number];
  to_drawing: { x: Polynomial; y: Polynomial };
  to_work: { x: Polynomial; y: Polynomial };
  max_error_m: number;
}

export interface DrawingFrame {
  crs: { id: string; name: string };
  unit: DrawingUnit;
  maxErrorM: number;
  /** Null when the position is outside the area the engine verified. */
  toDrawing(point: Vec): Vec | null;
  toWork(drawing: Vec): Vec | null;
}

/** The fit must be far below drafting precision, or the coordinates are not shown at all. */
export const MAX_FRAME_ERROR_M = 0.0005;

function evaluate(coefficients: Polynomial, degree: number, x: number, y: number) {
  let total = 0, index = 0;
  for (let order = 0; order <= degree; order++) {
    for (let j = 0; j <= order; j++) total += (coefficients[index++] ?? 0) * x ** (order - j) * y ** j;
  }
  return total;
}

export function drawingFrame(data: DrawingFrameData): DrawingFrame | null {
  if (!isDrawingUnit(data.unit) || !(data.max_error_m <= MAX_FRAME_ERROR_M) || !(data.reach_m > 0)) return null;
  const { reach_m: reach, degree, centre_xy: [cx, cy] } = data;
  const inside = ([x, y]: Vec) => Math.max(Math.abs(x), Math.abs(y)) <= reach * 1.001;
  return {
    crs: data.crs, unit: data.unit, maxErrorM: data.max_error_m,
    toDrawing(point) {
      if (!inside(point)) return null;
      const x = point[0] / reach, y = point[1] / reach;
      return [cx + evaluate(data.to_drawing.x, degree, x, y), cy + evaluate(data.to_drawing.y, degree, x, y)];
    },
    toWork([dx, dy]) {
      // Normalised by the size of the area in drawing units, as the engine fitted it.
      const size = Math.hypot(data.to_drawing.x[1], data.to_drawing.y[1]);
      const x = (dx - cx) / size, y = (dy - cy) / size;
      if (Math.max(Math.abs(x), Math.abs(y)) > 1.5) return null;
      const point: Vec = [evaluate(data.to_work.x, degree, x, y), evaluate(data.to_work.y, degree, x, y)];
      return inside(point) ? point : null;
    },
  };
}
