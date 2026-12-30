import type { FeatureCollection } from 'geojson';
import type { LngLat } from '../../../shared/types/geo';
import type { ReferencePoint, RunDrafting } from '../api/drafting-api';
import type { SourceLine } from '../core/drawing';
import type { WorkFrame } from '../core/geo/work-frame';
import type { VerifiedWidth } from '../core/ops/roads';
import type { SnapPoint } from '../core/snap/snap';

/** The layer name a reference source has in the drafting session. */
export const sourceLayer = (id: string) => `reference:${id}`;

/** Lines that can be snapped to but not edited: reference sources, and the read-only line layers of the run. */
export function referenceLines(run: RunDrafting, readOnly: Iterable<{ layer: string; data: FeatureCollection }>): SourceLine[] {
  const lines: SourceLine[] = run.sources.flatMap(source => source.lines.map(({ points, road_id, side }, index) =>
    ({ id: `${source.id}/${index}`, layer: sourceLayer(source.id), points, properties: { name: source.name, road_id, side, grade: source.quality.grade } })));
  for (const { layer, data } of readOnly) {
    data.features.forEach(({ geometry, properties }, index) => {
      const parts = geometry?.type === 'LineString' ? [geometry.coordinates] : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
      parts.forEach((part, k) => lines.push({ id: `${layer}/${index}.${k}`, layer, points: part.map(([lng, lat]): LngLat => [lng, lat]), properties: properties ?? {} }));
    });
  }
  return lines;
}

/** Survey points, the engine's checkpoints and reference coordinates. `hidden` holds the sources the engineer switched off. */
export function referencePoints(run: RunDrafting, frame: WorkFrame, hidden: ReadonlySet<string>): SnapPoint[] {
  const point = ({ id, label, at, kind }: ReferencePoint): SnapPoint => ({ id, label, p: frame.toLocal(at), ll: at, kind: 'node', computed: kind === 'checkpoint' });
  return [...run.points.map(point), ...run.sources.filter(({ id }) => !hidden.has(sourceLayer(id))).flatMap(source => source.points.map(point))];
}

export const verifiedWidths = (run: RunDrafting): VerifiedWidth[] => run.verified_widths.map(({ key, kind, width_m, at, source }) => ({ key, kind, widthM: width_m, at, source }));

/** Widths that were measured and are stored with the road itself. Mapped and estimated widths are not measured. */
export function measuredWidths(lines: Iterable<{ layer: string; properties: Readonly<Record<string, unknown>> }>, keyOf: (line: { layer: string; properties: Readonly<Record<string, unknown>> }) => string): VerifiedWidth[] {
  const widths = new Map<string, VerifiedWidth>();
  for (const line of lines) {
    const { layer, properties: { width_source: source, width_m: width } } = line;
    if (!['road_left_edges', 'road_right_edges'].includes(layer) || !['survey_width', 'station_measured'].includes(String(source))) continue;
    const key = keyOf(line);
    if (key && typeof width === 'number' && width > 0) widths.set(key, { key, kind: 'modeled', widthM: width, source: 'Measured width' });
  }
  return [...widths.values()];
}
