import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import type { EditorLine } from './types';

export type ReplicaMode = 'copy' | 'mirror' | 'rotate' | 'intersection';

export function replicateLine(line: EditorLine, mode: Exclude<ReplicaMode, 'intersection'>, from: LngLat, to: LngLat) {
  const frame = localFrame(from);
  const [dx, dy] = frame.toLocal(to);
  const length = Math.hypot(dx, dy);
  if (mode !== 'rotate' && length < 0.001) return null;
  const ux = mode === 'mirror' ? dx / length : 0;
  const uy = mode === 'mirror' ? dy / length : 0;
  function transform(point: LngLat): LngLat {
    const [x, y] = frame.toLocal(point);
    if (mode === 'copy') return x === 0 && y === 0 ? to : frame.toLngLat(x + dx, y + dy);
    if (mode === 'rotate') return frame.toLngLat(-x, -y);
    const along = x * ux + y * uy;
    return frame.toLngLat(2 * ux * along - x, 2 * uy * along - y);
  }
  const { id: _id, ...source } = line;
  const properties = { ...source.properties };
  for (const key of ['corner_fit_arcs', 'shaped_curves']) {
    const curves = properties[key];
    if (Array.isArray(curves)) properties[key] = curves.map((curve: LngLat[]) => curve.map(transform));
  }
  return { ...source, points: line.points.map(transform), properties };
}

export const INTERSECTION_COPIES = ['Mirror across road 1', 'Mirror across road 2', 'Diagonally opposite'];

export function intersectionCopies(line: EditorLine, center: LngLat, axes: readonly LngLat[]) {
  if (axes.length !== 2) return [];
  const frame = localFrame(center);
  const [ax, ay] = frame.toLocal(axes[0]);
  const [bx, by] = frame.toLocal(axes[1]);
  const length = Math.hypot(ax, ay) * Math.hypot(bx, by);
  if (!length || Math.abs(ax * by - ay * bx) / length < 0.1) return [];
  const first = replicateLine(line, 'mirror', center, axes[0]);
  const second = replicateLine(line, 'mirror', center, axes[1]);
  const diagonal = replicateLine(line, 'rotate', center, center);
  return first && second && diagonal ? [first, second, diagonal] : [];
}
