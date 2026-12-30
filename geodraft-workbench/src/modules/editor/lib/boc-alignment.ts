import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { sameRoad } from './road-section-shift';
import type { EditorDocument, EditorLine } from './types';

export const ALIGNMENT_WARNING_COLOR = '#fb923c';
export const isRoadCenter = (line: EditorLine) => line.layer === 'plat_boc_centerlines' || line.layer === 'road_centerlines';

export function bocEdges(doc: EditorDocument, center: EditorLine) {
  return doc.order.map(id => doc.lines[id]).filter(line => line.layer === 'plat_boc_edges' && sameRoad(center, line));
}

/** Check the midpoint between the nearest opposite BOC edges along each perpendicular section. */
export function centerMisaligned(points: readonly LngLat[], edges: readonly LngLat[][]) {
  if (edges.length === 0) return false;
  const step = Math.max(1, Math.ceil((points.length - 1) / 12));
  for (let i = 1; i < points.length; i += step) {
    const start = points[i - 1];
    const end = points[i];
    const heading = localFrame(start).toLocal(end);
    const length = Math.hypot(...heading);
    if (length < 0.05) continue;
    const [ux, uy] = heading.map(value => value / length);
    for (const t of [0.15, 0.5, 0.85]) {
      const frame = localFrame([start[0] + (end[0] - start[0]) * t, start[1] + (end[1] - start[1]) * t]);
      let left = Infinity;
      let right = Infinity;
      const offsets: number[] = [];
      for (const edge of edges) {
        for (let k = 1; k < edge.length; k++) {
          const [ax, ay] = frame.toLocal(edge[k - 1]);
          const [bx, by] = frame.toLocal(edge[k]);
          const a = ax * ux + ay * uy;
          const b = bx * ux + by * uy;
          if (a * b > 0 || Math.abs(a - b) < 0.001) continue;
          const f = a / (a - b);
          const offset = ux * (ay + (by - ay) * f) - uy * (ax + (bx - ax) * f);
          if (Math.abs(offset) <= 40) offsets.push(offset);
          if (offset > 0) left = Math.min(left, offset);
          else if (offset < 0) right = Math.min(right, -offset);
        }
      }
      if (left <= 40 && right <= 40 && Math.abs(left - right) > 1) return true;
      if ((!Number.isFinite(left) || !Number.isFinite(right)) && offsets.length > 1
        && Math.max(...offsets) - Math.min(...offsets) > 1) return true;
    }
  }
  return false;
}
