import { useEffect } from 'react';
import L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';
import { layerStyle } from '../../layers';
import { useMap } from '../../map';
import { useReferences } from '../state/ReferencesProvider';

/** Above the read-only layers (400), and under the lines of the drawing itself (420). */
const PANE_Z = 410;
const toLatLngs = (points: readonly LngLat[]) => points.map(([lng, lat]): L.LatLngTuple => [lat, lng]);

/** The lines of other drawings, faded and dashed. They take no clicks, so nothing can select or change them. Place it inside MapCanvas. */
export function ReferencesLayer() {
  const map = useMap(), { references, loaded, isShown, target } = useReferences();

  useEffect(() => {
    const shown = references?.filter(isShown).flatMap(({ id }) => loaded.get(id)?.lines ?? []) ?? [];
    if (!shown.length) return;
    const pane = map.getPane('gd-references') ?? map.createPane('gd-references');
    pane.style.zIndex = String(PANE_Z);
    pane.style.pointerEvents = 'none';
    const renderer = L.canvas({ pane: 'gd-references', padding: 0.5 }), group = L.layerGroup().addTo(map);
    for (const { layer, points } of shown) {
      L.polyline(toLatLngs(points), { renderer, pane: 'gd-references', interactive: false, color: layerStyle(layer).color, weight: 1.5, opacity: 0.55, dashArray: '6 4' }).addTo(group);
    }
    return () => { group.remove(); renderer.remove(); };
  }, [map, references, loaded, isShown]);

  useEffect(() => {
    if (target) map.fitBounds(L.latLngBounds(target.lines.flatMap(line => toLatLngs(line.points))), { padding: [24, 24], maxZoom: 20 });
  }, [map, target]);
  return null;
}
