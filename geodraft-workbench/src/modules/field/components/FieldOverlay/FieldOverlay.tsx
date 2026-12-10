import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../../map';
import { fieldColor, fieldLineStyle, fieldTooltip } from '../../lib/field-style';
import { useField } from '../../state/FieldProvider';

/** Map layer for the scanned field GeoPackage: its points and the road edges estimated from them. */
export function FieldOverlay() {
  const map = useMap();
  const { scan } = useField();

  useEffect(() => {
    if (!scan) return;
    const layer = L.geoJSON(scan.map, {
      filter: feature => {
        const kind = feature.properties?.feature;
        return kind === 'BOC' || kind === 'ROW' || (feature.geometry?.type === 'Point' && kind !== 'boc_midpoint');
      },
      pointToLayer: (feature, position) => L.circleMarker(position, {
        radius: 5,
        color: fieldColor(feature),
        weight: 2,
        fillOpacity: 0.6,
      }),
      style: feature => feature ? fieldLineStyle(feature) : {},
      onEachFeature: (feature, target) => {
        const text = fieldTooltip(feature);
        if (!text) return;
        // An element, not a string: Leaflet would read a string as HTML, and road names come from the uploaded file.
        const label = document.createElement('span');
        label.textContent = text;
        target.bindTooltip(label);
      },
    }).addTo(map);
    const bounds = layer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds.pad(0.2), { padding: [24, 24], maxZoom: 18 });
    return () => { layer.remove(); };
  }, [map, scan]);

  return null;
}
