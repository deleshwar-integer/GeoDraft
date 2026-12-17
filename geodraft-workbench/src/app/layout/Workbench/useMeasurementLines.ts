import { useMemo } from 'react';
import type { Feature, FeatureCollection } from 'geojson';
import { isEditableLayer, useEditor } from '../../../modules/editor';
import { layerKey, layerStyle, useLayers } from '../../../modules/layers';
import type { LngLat } from '../../../shared/types/geo';

interface MeasurementLine {
  points: LngLat[];
  color: string;
  dashed: boolean;
}

function linesOf(feature: Feature, color: string, dashed: boolean): MeasurementLine[] {
  const { geometry } = feature;
  const parts = geometry?.type === 'LineString' ? [geometry.coordinates]
    : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
  return parts.map(part => ({ points: part.map(([x, y]): LngLat => [x, y]), color, dashed }));
}

/** The lines the ruler can measure from: the field scan while it is shown, or else the visible layers and the edited lines. */
export function useMeasurementLines(scan: FeatureCollection | null): MeasurementLine[] {
  const { state: { doc } } = useEditor();
  const { layers } = useLayers();

  // Reference geometry is copied here only when a layer changes, not on every edit.
  const reference = useMemo(() => {
    if (scan) return scan.features.flatMap(feature => {
      const kind = feature.properties?.feature;
      return kind === 'BOC' || kind === 'ROW'
        ? linesOf(feature, layerStyle(kind === 'BOC' ? 'plat_boc_edges' : 'plat_row_edges').color, true) : [];
    });
    return layers.filter(({ enabled, entry }) => enabled && !isEditableLayer(layerKey(entry.name))).flatMap(({ entry, data }) => {
      const { color } = layerStyle(layerKey(entry.name));
      return (data?.features ?? []).flatMap(feature => linesOf(feature, color, false));
    });
  }, [layers, scan]);

  return useMemo(() => {
    if (scan) return reference;
    const enabled = new Set<string>(layers.filter(layer => layer.enabled).map(layer => layerKey(layer.entry.name)));
    const edited = doc.order.map(id => doc.lines[id]).filter(line => enabled.has(line.layer) || line.manual).map(line => ({
      points: line.points, color: layerStyle(line.layer).color, dashed: line.properties.position_status === 'auto_preview',
    }));
    return [...reference, ...edited];
  }, [reference, scan, layers, doc]);
}
