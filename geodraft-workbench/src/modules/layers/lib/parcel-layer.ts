import L from 'leaflet';
import type { FeatureCollection } from 'geojson';
import '../styles/parcel-address.css';

function value(raw: unknown) {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : '';
}

function details(properties: Record<string, unknown> | null) {
  const props = properties ?? {};
  const container = document.createElement('div');
  const title = document.createElement('strong');
  title.textContent = 'Parcel property address';
  container.append(title);
  const list = document.createElement('dl');
  for (const [label, text] of [
    ['Street address', value(props.address) || 'Address unavailable from this source'],
    ['House number', value(props.house_number) || 'Not provided'],
    ['Parcel / tax ID', value(props.parcel_number) || 'Not provided'],
    ['Source', value(props.source) || 'Not provided'],
    ['Drawing status', value(props.alignment_status) || 'Original source edges clipped to DA'],
  ]) {
    const term = document.createElement('dt');
    term.textContent = label;
    term.style.fontWeight = '600';
    const content = document.createElement('dd');
    content.textContent = text;
    content.style.margin = '0 0 6px';
    list.append(term, content);
  }
  container.append(list);
  return container;
}

/** Parcel edge evidence with source-provided house numbers, positioned inside the clipped parcel. */
export function parcelLayer(data: FeatureCollection, map: L.Map) {
  const group = L.featureGroup();
  const labels: L.Marker[] = [];
  const credit = document.createElement('span');
  credit.textContent = [...new Set(data.features.map(feature => String(feature.properties?.attribution ?? feature.properties?.source ?? 'Parcel GIS provider')))].join('; ');
  L.geoJSON(data, {
    interactive: true,
    bubblingMouseEvents: false,
    attribution: credit.innerHTML,
    style: { color: '#f59e0b', weight: 1.5, fillOpacity: 0 },
    onEachFeature: (feature, line) => {
      line.bindPopup(() => details(feature.properties));
      const props = feature.properties ?? {};
      const number = value(props.house_number);
      const lon = props.label_lon;
      const lat = props.label_lat;
      if (!number || typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)) return;
      const text = document.createElement('span');
      text.className = 'parcel-house-number';
      text.textContent = number;
      const marker = L.marker([lat, lon], {
        icon: L.divIcon({ html: text.outerHTML, className: 'parcel-address-icon', iconSize: [60, 18], iconAnchor: [30, 9] }),
        keyboard: true, title: value(props.address) || 'House number ' + number,
      }).bindPopup(() => details(props));
      marker.addTo(group);
      labels.push(marker);
    },
  }).addTo(group);
  const sync = () => {
    for (const label of labels) {
      const element = label.getElement();
      if (element) element.style.display = map.getZoom() >= 17 ? '' : 'none';
    }
  };
  group.on('add', () => { sync(); map.on('zoomend', sync); });
  group.on('remove', () => map.off('zoomend', sync));
  return group;
}
