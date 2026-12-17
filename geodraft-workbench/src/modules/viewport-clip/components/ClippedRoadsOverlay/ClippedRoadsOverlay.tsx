import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { layerKey, layerStyle, ROAD_LAYER, useLayers } from '../../../layers';
import { useMap, useMapBounds } from '../../../map';
import { RoadClipper } from '../../lib/road-clipper';
import { useViewportClip } from '../../state/ViewportClipProvider';

/** Draws only the part of the mapped roads inside the visible area, for a lighter map on large runs. */
export function ClippedRoadsOverlay() {
  const map = useMap();
  const bounds = useMapBounds();
  const { layers } = useLayers();
  const { enabled, result, setResult, fail } = useViewportClip();
  const onFailure = useRef(fail);
  useEffect(() => { onFailure.current = fail; });
  const clipper = useRef<RoadClipper | null>(null);

  const roads = layers.find(layer => layerKey(layer.entry.name) === ROAD_LAYER);
  const data = roads?.data;
  const active = enabled && !!roads?.enabled && !!data;

  useEffect(() => {
    const worker = new RoadClipper(setResult, reason => onFailure.current(reason));
    clipper.current = worker;
    return () => {
      worker.dispose();
      clipper.current = null;
    };
  }, [setResult]);

  useEffect(() => {
    clipper.current?.setRoads(data);
  }, [data]);

  useEffect(() => {
    if (!active) {
      clipper.current?.cancel();
      setResult(undefined);
      return;
    }
    const frame = requestAnimationFrame(() => clipper.current?.clip(bounds));
    return () => cancelAnimationFrame(frame);
  }, [active, bounds, data, setResult]);

  useEffect(() => {
    if (!result) return;
    const { segments } = result;
    const paths: L.LatLngTuple[][] = [];
    for (let i = 0; i < segments.length; i += 4) {
      paths.push([[segments[i + 1], segments[i]], [segments[i + 3], segments[i + 2]]]);
    }
    const { color, weight } = layerStyle(ROAD_LAYER);
    const lines = L.polyline(paths, { color, weight, interactive: false }).addTo(map);
    return () => { lines.remove(); };
  }, [map, result]);

  return null;
}
