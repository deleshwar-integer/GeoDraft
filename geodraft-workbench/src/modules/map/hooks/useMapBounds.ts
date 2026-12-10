import { useEffect, useState } from 'react';
import type { Bounds } from '../../../shared/types/geo';
import { useMap } from '../state/MapContext';

/** The visible area, refreshed when panning or zooming ends. */
export function useMapBounds() {
  const map = useMap();
  const [bounds, setBounds] = useState<Bounds>(() => readBounds(map));

  useEffect(() => {
    const update = () => setBounds(readBounds(map));
    map.on('moveend', update);
    update();
    return () => { map.off('moveend', update); };
  }, [map]);

  return bounds;
}

function readBounds(map: L.Map): Bounds {
  const view = map.getBounds();
  return [view.getWest(), view.getSouth(), view.getEast(), view.getNorth()];
}
