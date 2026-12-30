import { useEffect, useState } from 'react';
import { useMapViewVersion } from './useMapViewVersion';
import type { Bounds } from '../../../shared/types/geo';
import { useMap } from '../state/MapContext';

/** The visible area, refreshed when panning or zooming ends. */
export function useMapBounds() {
  const map = useMap();
  const version = useMapViewVersion();
  const [bounds, setBounds] = useState<Bounds>(() => readBounds(map));

  useEffect(() => {
    setBounds(readBounds(map));
  }, [map, version]);

  return bounds;
}

function readBounds(map: L.Map): Bounds {
  const view = map.getBounds();
  return [view.getWest(), view.getSouth(), view.getEast(), view.getNorth()];
}
