import type { Drawing, Entity } from '../core/drawing';
import { closestOnPath, pathLength, pointOnPath, paramOfStation, stationOf } from '../core/geometry/path';
import { atBend, crossSection, normalKey, roadOf, widthOf, widthProfile, type VerifiedWidth } from '../core/ops/roads';

export interface RoadWidth { name: string; kind: string; widthM: number | null; verifiedM: number | null; source: string | null; left: number | null; right: number | null }

/** Width of the road a line belongs to, measured square to its centreline at the middle of the line. */
export function roadWidthAt(drawing: Drawing, entity: Entity, verified: readonly VerifiedWidth[]): RoadWidth | null {
  const road = roadOf(drawing, entity);
  if (!road || !road.centre.length) return null;
  const middle = pointOnPath(entity.path, paramOfStation(entity.path, pathLength(entity.path) / 2));
  const nearest = road.centre.map(({ path }) => ({ path, hit: closestOnPath(path, middle) })).filter(item => item.hit !== null).sort((a, b) => a.hit!.distance - b.hit!.distance)[0];
  if (!nearest) return null;
  const station = stationOf(nearest.path, nearest.hit!.param), section = crossSection(nearest.path, station, road.edges.map(edge => edge.path));
  const own = verified.filter(item => item.kind === road.kind && normalKey(item.key) === road.key);
  const at = widthProfile(road.centre.map(item => item.path), own.map(({ widthM, at: place }) => ({ widthM, at: place && drawing.frame.toLocal(place) })));
  const { left, right } = section, bend = atBend(nearest.path, section);
  return { name: road.name, kind: road.kind, widthM: bend ? null : widthOf(section), verifiedM: own.length ? at(nearest.path, station) : null, source: own[0]?.source ?? null, left, right };
}
