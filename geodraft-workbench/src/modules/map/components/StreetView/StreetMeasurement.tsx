import { useEffect, useMemo, useState } from 'react';
import type { FeatureCollection } from 'geojson';
import L from 'leaflet';
import type { LngLat } from '../../../../shared/types/geo';
import type { BasemapId } from '../../lib/basemaps';
import { nearbyFieldWidths } from '../../lib/field-widths';
import { useMap } from '../../state/MapContext';
import { MapCanvas } from '../MapCanvas';
import { DistanceRuler } from '../MapToolbar/DistanceRuler';

export interface StreetMeasurementData {
  lines: readonly { points: LngLat[]; color: string; dashed: boolean }[];
  survey?: FeatureCollection;
  basemap: Exclude<BasemapId, 'street' | 'cad'>;
}

const MEASURE_ZOOM = 20;
const formatWidth = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const toMap = ([lng, lat]: LngLat): L.LatLngTuple => [lat, lng];

function MeasurementLayers({ position, lines, station }: {
  position: google.maps.LatLngLiteral;
  lines: StreetMeasurementData['lines'];
  station?: LngLat;
}) {
  const map = useMap();
  const { lat, lng } = position;
  useEffect(() => { map.panTo([lat, lng], { animate: false }); }, [map, lat, lng]);
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    for (const line of lines) L.polyline(line.points.map(toMap), {
      color: line.color, weight: 1.5, dashArray: line.dashed ? '7 5' : undefined, interactive: false,
    }).addTo(group);
    return () => { group.remove(); };
  }, [map, lines]);
  useEffect(() => {
    const group = L.layerGroup().addTo(map);
    L.circleMarker([lat, lng], { radius: 5, color: '#fff', fillColor: '#7c3aed', fillOpacity: 1, interactive: false }).addTo(group);
    if (station) L.circleMarker(toMap(station), {
      radius: 5, color: '#fff', fillColor: '#ea580c', fillOpacity: 1, interactive: false,
    }).addTo(group);
    return () => { group.remove(); };
  }, [map, lat, lng, station]);
  return null;
}

export function StreetMeasurement({ position, data, onClose }: {
  position: google.maps.LatLngLiteral;
  data: StreetMeasurementData;
  onClose(): void;
}) {
  const [start, setStart] = useState<LngLat | null>(null);
  const center: LngLat = [position.lng, position.lat];
  const station = nearbyFieldWidths(data.survey, start ?? center);
  const paths = useMemo(() => data.lines.map(line => line.points), [data.lines]);
  return <section aria-label="Street View road measurement"
    className="absolute inset-x-0 bottom-0 z-10 flex h-[55%] flex-col border-t border-edge bg-panel md:inset-y-0 md:left-auto md:right-0 md:h-full md:w-[42%] md:border-l md:border-t-0">
    <div className="shrink-0 border-b border-edge px-3 py-2">
      <h2 className="text-sm font-semibold">Measure on satellite map</h2>
    </div>
    <div className="relative min-h-0 flex-1">
      <MapCanvas basemap={data.basemap} initialCenter={center} initialZoom={MEASURE_ZOOM}>
        <MeasurementLayers position={position} lines={data.lines} station={station?.point} />
        <div className="absolute inset-x-0 top-0 z-[1000] pl-12">
          <DistanceRuler roadPaths={paths} onClose={onClose} embedded onMeasurementStart={setStart} />
        </div>
      </MapCanvas>
    </div>
    {station && <div className="shrink-0 border-t border-edge px-3 py-2 text-xs">
      <p className="font-semibold">Nearby field widths</p>
      <p className="text-muted">{station.road ? `${station.road} · ` : ''}{formatWidth.format(station.distance)} m from {start ? 'measurement start' : 'panorama'}</p>
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {station.widths.map(({ edge, value }) => <span key={edge}>{edge} {formatWidth.format(value)} {station.unit}</span>)}
      </div>
    </div>}
  </section>;
}
