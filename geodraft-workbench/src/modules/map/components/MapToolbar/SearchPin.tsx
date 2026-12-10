import { useEffect } from 'react';
import L from 'leaflet';
import '../../styles/search-pin.css';
import type { LngLat } from '../../../../shared/types/geo';
import { formatPoint } from '../../lib/coordinates';
import { useMap } from '../../state/MapContext';

const PIN = `<svg width="28" height="36" viewBox="0 0 28 36" aria-hidden="true">
  <path d="M14 35S2 22 2 13.5C2 6.6 7.4 1 14 1s12 5.6 12 12.5C26 22 14 35 14 35z" fill="#ef4444" stroke="#fff" stroke-width="2"/>
  <circle cx="14" cy="13.5" r="4.5" fill="#fff"/>
</svg>`;

/** A pin at the place the engineer searched for, with its coordinates above it. It does not take map clicks. */
export function SearchPin({ point }: { point: LngLat }) {
  const map = useMap();

  useEffect(() => {
    const [lng, lat] = point;
    const marker = L.marker([lat, lng], {
      interactive: false,
      keyboard: false,
      icon: L.divIcon({ className: 'geodraft-search-pin', html: PIN, iconSize: [28, 36], iconAnchor: [14, 35] }),
    }).addTo(map);
    marker.bindTooltip(formatPoint(point), {
      permanent: true, direction: 'top', offset: [0, -36], className: 'geodraft-search-pin-label',
    });
    return () => { marker.remove(); };
  }, [map, point]);

  return null;
}
