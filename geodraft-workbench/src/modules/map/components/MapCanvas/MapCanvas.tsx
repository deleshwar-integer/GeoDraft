import { useEffect, useRef, useState, type ReactNode } from 'react';
import L from 'leaflet';
import type { LngLat } from '../../../../shared/types/geo';
import { Notice } from '../../../../shared/ui';
import { BASEMAPS, type BasemapId } from '../../lib/basemaps';
import { GOOGLE_PROBLEMS, watchGoogleCredit, type GoogleProblem } from '../../lib/google-credit';
import { MapContext } from '../../state/MapContext';

interface MapCanvasProps {
  basemap: BasemapId;
  initialCenter?: LngLat;
  initialZoom?: number;
  /** Map layers and controls. They render once the map exists and read it with useMap. */
  children?: ReactNode;
}

export function MapCanvas({ basemap, children, initialCenter, initialZoom }: MapCanvasProps) {
  const initialView = useRef({ center: initialCenter, zoom: initialZoom });
  const container = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const [googleProblem, setGoogleProblem] = useState<GoogleProblem | null>(null);

  useEffect(() => {
    if (!container.current) return;
    // Shift+drag is the editor's box selection, so Leaflet's box zoom stays off.
    const { center, zoom } = initialView.current;
    const instance = L.map(container.current, { preferCanvas: true, boxZoom: false })
      .setView(center ? [center[1], center[0]] : [28.632, 77.217], zoom ?? 12);
    const resize = new ResizeObserver(() => instance.invalidateSize());
    resize.observe(container.current);
    setMap(instance);
    return () => {
      resize.disconnect();
      instance.remove();
      setMap(null);
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const { url, attribution, maxZoom, maxNativeZoom } = BASEMAPS[basemap];
    const tiles = L.tileLayer(url, { attribution, maxZoom, maxNativeZoom });
    const stopCredit = basemap === 'google' ? watchGoogleCredit(map, tiles, setGoogleProblem) : undefined;
    tiles.addTo(map);
    return () => {
      stopCredit?.();
      tiles.remove();
    };
  }, [map, basemap]);

  return <div className="relative size-full">
    <div ref={container} aria-label="Project map" className="size-full bg-field" />
    {googleProblem && <Notice tone={googleProblem === 'no-imagery' ? 'warn' : 'error'}
      className="absolute bottom-10 left-1/2 z-[1000] max-w-[90%] -translate-x-1/2 shadow-lg">
      {GOOGLE_PROBLEMS[googleProblem]}
    </Notice>}
    {map && <MapContext.Provider value={map}>{children}</MapContext.Provider>}
  </div>;
}
