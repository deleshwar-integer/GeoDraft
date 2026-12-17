import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import { Minus, Plus, Scan } from 'lucide-react';
import { Button } from '../../../../shared/ui';
import { useMap } from '../../../map';
import { touchedLineIds } from '../../lib/document-ops';
import { useEditor } from '../../state/EditorProvider';

/** Main map navigation remains available in Extract, Edit, and survey preview. */
export function MapViewControls({ active }: { active: boolean }) {
  const map = useMap();
  const controls = useRef<HTMLDivElement>(null);
  const { state: { doc, selection } } = useEditor();
  const [mapZoom, setMapZoom] = useState(map.getZoom());
  useEffect(() => {
    const host = controls.current;
    if (host) {
      L.DomEvent.disableClickPropagation(host);
      L.DomEvent.disableScrollPropagation(host);
    }
    map.zoomControl?.remove();
    const changed = () => setMapZoom(map.getZoom());
    map.on('zoomend', changed);
    return () => {
      map.off('zoomend', changed);
      if (host) L.DomEvent.off(host);
      map.zoomControl?.addTo(map);
    };
  }, [map]);
  const zoom = (delta: number) => map.setZoom(Math.max(map.getMinZoom(), Math.min(24, map.getZoom() + delta)), { animate: false });
  function focus() {
    if (!active) return;
    const points = touchedLineIds(selection).flatMap(id => doc.lines[id]?.points ?? []);
    if (points.length) map.fitBounds(L.latLngBounds(points.map(([lng, lat]) => L.latLng(lat, lng))),
      { padding: [50, 50], maxZoom: 24, animate: false });
  }
  return <div ref={controls} role="group" aria-label="Map editing view"
    className="absolute left-3 top-3 z-[1000] flex items-center gap-0.5 rounded-lg border border-edge bg-panel p-1 shadow-lg"
    onPointerDown={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}
    onClick={event => event.stopPropagation()} onWheel={event => event.stopPropagation()}>
    <Button size="sm" variant="ghost" className="size-7 min-w-0 rounded-md p-0" title="Zoom out" aria-label="Zoom out" disabled={mapZoom !== null && mapZoom <= map.getMinZoom()}
      onClick={() => zoom(-1)}><Minus size={14} aria-hidden /></Button>
    <span className="min-w-6 text-center text-xs tabular-nums text-muted" aria-live="polite" aria-label={`Zoom level ${mapZoom ?? 'unknown'}`} title="Zoom level">{mapZoom ?? '?'}</span>
    <Button size="sm" variant="ghost" className="size-7 min-w-0 rounded-md p-0" title="Zoom in" aria-label="Zoom in" disabled={(mapZoom ?? 0) >= 24}
      onClick={() => zoom(1)}><Plus size={14} aria-hidden /></Button>
    <span className="mx-0.5 h-4 w-px bg-edge" aria-hidden />
    <Button size="sm" variant="ghost" className="size-7 min-w-0 rounded-md p-0" title="Focus selected" aria-label="Focus selected" disabled={!active || !touchedLineIds(selection).length}
      onClick={focus}><Scan size={14} aria-hidden /></Button>
  </div>;
}
