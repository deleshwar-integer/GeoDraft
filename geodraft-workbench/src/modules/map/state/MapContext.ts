import { createContext, useContext } from 'react';
import type L from 'leaflet';

export const MapContext = createContext<L.Map | null>(null);

/** The Leaflet map of the surrounding MapCanvas. */
export function useMap() {
  const map = useContext(MapContext);
  if (!map) throw new Error('useMap must be used inside MapCanvas.');
  return map;
}
