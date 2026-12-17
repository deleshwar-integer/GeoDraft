import type { Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import type { LineSource } from './line-index';
import type { EditableLayerId, EditorDocument, VertexSelection } from './types';

/**
 * Layers whose lines are spaced at measured offsets from each other (ROW, BOC, EOC, centerlines).
 * Moving one of them sideways changes those offsets, so a drag only slides them along their own direction.
 */
export const MEASURED_LAYERS: ReadonlySet<EditableLayerId> = new Set([
  'plat_row_edges', 'plat_boc_edges', 'plat_eoc_edges', 'plat_boc_centerlines',
  'road_left_edges', 'road_right_edges', 'road_centerlines',
]);

/** A conformal planar projection, so directions in it match directions on the ground. */
export interface Planar {
  toXY(point: LngLat): Point2;
  toLngLat(xy: Point2): LngLat;
}

/** The line through the dragged vertex that the drag is held to. `unit` has length 1 in planar units. */
export interface SlideAxis {
  origin: Point2;
  unit: Point2;
}

function direction(planar: Planar, from: LngLat, to: LngLat): Point2 | null {
  const [ax, ay] = planar.toXY(from);
  const [bx, by] = planar.toXY(to);
  const length = Math.hypot(bx - ax, by - ay);
  return length > 1e-9 ? [(bx - ax) / length, (by - ay) / length] : null;
}

/**
 * The axis a drag is held to, or null when the drag is free.
 * - Every vertex of the grabbed line is moving (the whole line): it slides along its chord, start to end.
 * - Only an end vertex of the line is moving: it extends or trims along its end segment.
 * Interior vertices follow their neighbouring segment direction. Other layers stay free.
 */
export function slideAxis(doc: EditorDocument, group: VertexSelection, lineId: string, index: number, planar: Planar): SlideAxis | null {
  const line = doc.lines[lineId];
  if (!line || line.points.length < 2 || !MEASURED_LAYERS.has(line.layer)) return null;
  const moving = new Set(group[lineId] ?? []);
  const last = line.points.length - 1;
  const origin = planar.toXY(line.points[index]);

  if (line.points.every((_, vertex) => moving.has(vertex))) {
    const unit = direction(planar, line.points[0], line.points[last])
      ?? direction(planar, line.points[Math.max(0, index - 1)], line.points[Math.min(last, index + 1)]);
    return unit && { origin, unit };
  }
  const unit = index === 0 ? direction(planar, line.points[1], line.points[0])
    : index === last ? direction(planar, line.points[last - 1], line.points[last])
    : direction(planar, line.points[index - 1], line.points[index + 1]);
  return unit && { origin, unit };
}

/** The point on the axis closest to the cursor. */
export function projectOntoAxis(axis: SlideAxis, [x, y]: Point2): Point2 {
  const t = (x - axis.origin[0]) * axis.unit[0] + (y - axis.origin[1]) * axis.unit[1];
  return [axis.origin[0] + t * axis.unit[0], axis.origin[1] + t * axis.unit[1]];
}

/**
 * Snap a sliding vertex to nearby geometry without leaving its axis.
 * Candidates are where the axis crosses another line's segment, and other vertices lying within `radius` of the axis
 * (taken at their foot on the axis). The candidate nearest the slid position within `radius` wins.
 * Returns a planar point on the axis, or undefined when nothing is close enough.
 */
export function snapAlongAxis(
  doc: LineSource,
  visible: ReadonlySet<string>,
  axis: SlideAxis,
  slid: Point2,
  planar: Planar,
  radius: number,
  excluded?: ReadonlySet<string>,
): Point2 | undefined {
  const [ux, uy] = axis.unit;
  let best: Point2 | undefined;
  let bestDistance = radius;
  const consider = (point: Point2) => {
    const distance = Math.hypot(point[0] - slid[0], point[1] - slid[1]);
    if (distance < bestDistance) { best = point; bestDistance = distance; }
  };

  for (const id of doc.order) {
    const line = doc.lines[id];
    if (!line || !visible.has(line.layer) || excluded?.has(id)) continue;
    const points = line.points.map(point => planar.toXY(point));
    for (const point of points) {
      // Perpendicular gap from the axis: a vertex farther than the radius would need a sideways move.
      const gap = Math.abs((point[0] - axis.origin[0]) * uy - (point[1] - axis.origin[1]) * ux);
      if (gap <= radius) consider(projectOntoAxis(axis, point));
    }
    for (let segment = 0; segment < points.length - 1; segment++) {
      const [ax, ay] = points[segment];
      const [bx, by] = points[segment + 1];
      const dx = bx - ax, dy = by - ay;
      const denominator = ux * dy - uy * dx;
      if (Math.abs(denominator) < 1e-12) continue;
      // Fraction along the segment where the axis crosses it.
      const s = ((ax - axis.origin[0]) * uy - (ay - axis.origin[1]) * ux) / denominator;
      if (s < 0 || s > 1) continue;
      consider([ax + s * dx, ay + s * dy]);
    }
  }
  return best;
}
