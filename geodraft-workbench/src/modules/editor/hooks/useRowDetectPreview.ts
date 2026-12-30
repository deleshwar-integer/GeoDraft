import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { toLatLngs } from '../lib/leaflet-helpers';
import { useRowDetect } from '../state/row-detect';

/** Shows the ROW that is offered after a BOC edit. */
export function useRowDetectPreview(active: boolean) {
  const map = useMap(), { suggestion } = useRowDetect();
  useEffect(() => {
    if (!active || !suggestion) return;
    const group = L.layerGroup().addTo(map);
    for (const id of suggestion.selected)
      L.polyline(toLatLngs(suggestion.doc.lines[id].points), { color: '#22d3ee', weight: 3, dashArray: '8 5', interactive: false }).addTo(group);
    return () => { group.remove(); };
  }, [map, active, suggestion]);
}
