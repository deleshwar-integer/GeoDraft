import { useMemo } from 'react';
import { collectionBounds } from '../../../shared/lib/geojson-bounds';
import { useLayers } from '../state/LayersProvider';

/** Extent of the open run's boundary layer, or null while it is not loaded. */
export function useBoundaryBounds() {
  const { layers } = useLayers();
  const data = layers.find(layer => layer.entry.name === 'boundary.geojson')?.data;
  return useMemo(() => data ? collectionBounds(data) : null, [data]);
}
