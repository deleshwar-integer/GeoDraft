import { useEffect, useRef } from 'react';
import '../../styles/layer-labels.css';
import L from 'leaflet';
import type { FeatureCollection } from 'geojson';
import { useMap } from '../../../map';
import { DEFAULT_POINT_RADIUS, featureLabel, featureStyle, layerKey, layerStyle } from '../../lib/layer-catalog';
import { useRun } from '../../../run';
import { parcelLayer } from '../../lib/parcel-layer';
import { useLayers } from '../../state/LayersProvider';

/** Below this zoom the dimension labels are hidden, as they would overlap into an unreadable band. */
const LABEL_MIN_ZOOM = 17;

interface LayerOverlaysProps {
  /** Layer keys drawn by another component, such as the editable road lines. */
  exclude?: readonly string[];
}

/** Draws the read-only GeoJSON layers of the open run. */
export function LayerOverlays({ exclude = [] }: LayerOverlaysProps) {
  const map = useMap();
  const { layers } = useLayers();
  const { parcelPreview, view: savedView } = useRun();
  const group = useRef<L.LayerGroup | null>(null);
  const rendered = useRef(new Map<string, { data: FeatureCollection; layer: L.GeoJSON | L.FeatureGroup }>());
  const excluded = exclude.join('|');

  useEffect(() => {
    const target = L.layerGroup().addTo(map);
    group.current = target;
    const items = rendered.current;
    const container = map.getContainer();
    const syncLabels = () => container.classList.toggle('layer-labels-hidden', map.getZoom() < LABEL_MIN_ZOOM);
    syncLabels();
    map.on('zoomend', syncLabels);
    return () => {
      map.off('zoomend', syncLabels);
      container.classList.remove('layer-labels-hidden');
      target.remove();
      group.current = null;
      items.clear();
    };
  }, [map]);

  useEffect(() => {
    const target = group.current;
    if (!target) return;
    const skipped = new Set(excluded ? excluded.split('|') : []);
    const names = new Set(layers.map(({ entry }) => entry.name));
    for (const [name, item] of rendered.current) {
      if (names.has(name)) continue;
      target.removeLayer(item.layer);
      rendered.current.delete(name);
    }
    for (const { entry, data, enabled } of layers) {
      const key = layerKey(entry.name);
      let item = rendered.current.get(entry.name);
      if (item && item.data !== data) {
        target.removeLayer(item.layer);
        rendered.current.delete(entry.name);
        item = undefined;
      }
      if (!data) continue;
      if (!item) {
        const radius = layerStyle(key).radius ?? DEFAULT_POINT_RADIUS;
        const credit = document.createElement('span');
        if (key === 'parcels') credit.textContent = [...new Set(data.features.map(feature => String(feature.properties?.attribution ?? feature.properties?.source ?? 'Parcel GIS provider')))].join('; ');
        const layer = key === 'parcels' ? parcelLayer(data, map) : L.geoJSON(data, {
          ...(key === 'parcels' && { attribution: credit.innerHTML }),
          interactive: false,
          style: feature => {
            const { color, weight, fillOpacity, fillColor, dashArray } = featureStyle(key, feature?.properties);
            return { color, weight, fillOpacity, fillColor: fillColor ?? color, dashArray };
          },
          pointToLayer: (_, point) => L.circleMarker(point, { radius, interactive: false }),
          onEachFeature: ({ properties }, shape) => {
            const text = featureLabel(key, properties);
            if (!text) return;
            const point = shape instanceof L.CircleMarker;
            shape.bindTooltip(text, {
              permanent: true,
              className: 'layer-label',
              direction: point ? 'right' : 'center',
              offset: point ? [radius + 4, 0] : [0, 0],
            });
          },
        });
        item = { data, layer };
        rendered.current.set(entry.name, item);
        const bounds = layer.getBounds();
        // A drawing that was open before goes back to where the engineer was looking.
        if (key === 'boundary' && !savedView && bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 18 });
      }
      if (enabled && !skipped.has(key) && (key !== 'parcels' || !parcelPreview)) target.addLayer(item.layer);
      else target.removeLayer(item.layer);
    }
  }, [map, layers, excluded, parcelPreview, savedView]);

  return null;
}
