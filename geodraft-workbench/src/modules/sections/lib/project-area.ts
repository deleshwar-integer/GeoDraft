import type { FeatureCollection, Position } from 'geojson';
import type { DraftDocument } from '../../../../shared/draft/draft-document';
import type { SectionArea } from '../../../../shared/sections/section-api';
import type { LngLat } from '../../../shared/types/geo';

const toRing = (ring: readonly Position[]) => ring.map(([lng, lat]): LngLat => [lng, lat]);

/** The DA boundary as it is now, without holes. An outline that was edited in Drafting replaces the engine's, under the same number. */
export function projectArea(boundary: FeatureCollection | undefined, drafting: DraftDocument['drafting'] = {}): SectionArea | null {
  const outlines = (boundary?.features ?? []).flatMap(({ geometry }) =>
    geometry?.type === 'Polygon' ? [geometry.coordinates[0]] : geometry?.type === 'MultiPolygon' ? geometry.coordinates.map(part => part[0]) : [null]);
  const area = outlines.flatMap((ring, index) => {
    const edited = Object.hasOwn(drafting, `boundary:${index + 1}`) ? drafting[`boundary:${index + 1}`] : null;
    const points = edited && !edited.removed ? edited.points : ring && toRing(ring);
    return points && points.length > 3 ? [points] : [];
  });
  return area.length ? area : null;
}
