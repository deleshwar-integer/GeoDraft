import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { useMap } from '../../../map';
import { useBoundary } from '../../state/BoundaryProvider';

/** Zoom the map reaches when it is centred on the base point, unless it is already closer. */
const CENTER_ZOOM = 17;

// A drawn target instead of Leaflet's image marker, whose icon files a bundler does not copy.
const TARGET = L.divIcon({
  className: '',
  iconSize: [26, 26],
  iconAnchor: [13, 13],
  html: '<svg width="26" height="26" viewBox="0 0 26 26" fill="none" stroke-linecap="round">'
    + '<circle cx="13" cy="13" r="8" stroke="#fff" stroke-width="5"/><circle cx="13" cy="13" r="8" stroke="#dc2626" stroke-width="2.5"/>'
    + '<path d="M13 1v7M13 18v7M1 13h7M18 13h7" stroke="#fff" stroke-width="5"/><path d="M13 1v7M13 18v7M1 13h7M18 13h7" stroke="#dc2626" stroke-width="2.5"/>'
    + '</svg>',
});

/** Map layer for the CAD base point: shows it, takes a click to set it, and centres on it when asked. */
export function BasePointLayer() {
  const map = useMap();
  const { basePoint, picking, centerRequest, setBasePoint, stopPicking } = useBoundary();
  const handledCenter = useRef(centerRequest);

  useEffect(() => {
    if (!basePoint) return;
    const marker = L.marker([basePoint[1], basePoint[0]], { icon: TARGET, interactive: false, keyboard: false }).addTo(map);
    return () => { marker.remove(); };
  }, [map, basePoint]);

  useEffect(() => {
    if (centerRequest === handledCenter.current) return;
    handledCenter.current = centerRequest;
    if (basePoint) map.setView([basePoint[1], basePoint[0]], Math.max(CENTER_ZOOM, map.getZoom()));
  }, [map, centerRequest, basePoint]);

  useEffect(() => {
    if (!picking) return;
    const container = map.getContainer();
    container.style.cursor = 'crosshair';
    const onClick = (event: L.LeafletMouseEvent) => {
      // Panning past the date line gives longitudes beyond 180, which the engine rejects.
      const { lng, lat } = event.latlng.wrap();
      setBasePoint([lng, lat]);
      stopPicking();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') stopPicking();
    };
    map.on('click', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      map.off('click', onClick);
      window.removeEventListener('keydown', onKey);
      container.style.cursor = '';
    };
  }, [map, picking, setBasePoint, stopPicking]);

  return null;
}
