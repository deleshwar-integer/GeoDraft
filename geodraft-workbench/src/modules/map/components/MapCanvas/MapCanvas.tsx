import { useEffect, useRef, useState, type ReactNode } from 'react';
import L from 'leaflet';
import type { LngLat } from '../../../../shared/types/geo';
import { Button, Notice } from '../../../../shared/ui';
import { BASEMAPS, type BasemapId } from '../../lib/basemaps';
import { GOOGLE_PROBLEMS, watchGoogleCredit, type GoogleProblem } from '../../lib/google-credit';
import { installSmoothKeyboardPan } from '../../lib/smooth-keyboard-pan';
import { MapContext } from '../../state/MapContext';

interface MapCanvasProps {
  basemap: BasemapId;
  onBasemapChange?: (basemap: BasemapId) => void;
  initialCenter?: LngLat;
  initialZoom?: number;
  /** Map layers and controls. They render once the map exists and read it with useMap. */
  children?: ReactNode;
}

export function MapCanvas({ basemap, children, initialCenter, initialZoom, onBasemapChange }: MapCanvasProps) {
  const initialView = useRef({ center: initialCenter, zoom: initialZoom });
  const container = useRef<HTMLDivElement>(null);
  const displayed = useRef<{ tiles: L.TileLayer; stopCredit?: () => void } | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const [tileRetry, setTileRetry] = useState(0);
  const [googleProblem, setGoogleProblem] = useState<GoogleProblem | null>(null);

  useEffect(() => {
    if (!container.current) return;
    // Shift+drag is the editor's box selection, so Leaflet's box zoom stays off.
    const { center, zoom } = initialView.current;
    const instance = L.map(container.current, { preferCanvas: true, boxZoom: false, maxZoom: 24 })
      .setView(center ? [center[1], center[0]] : [28.632, 77.217], zoom ?? 12);
    const stopKeyboardPan = installSmoothKeyboardPan(instance);
    const resize = new ResizeObserver(() => instance.invalidateSize());
    resize.observe(container.current);
    setMap(instance);
    return () => {
      stopKeyboardPan();
      resize.disconnect();
      displayed.current?.stopCredit?.();
      displayed.current = null;
      instance.remove();
      setMap(null);
    };
  }, []);

  useEffect(() => {
    if (!map) return;
    const { url, attribution, maxZoom, maxNativeZoom } = BASEMAPS[basemap];
    if (url === null) {
      displayed.current?.stopCredit?.();
      displayed.current?.tiles.remove();
      displayed.current = null;
      return;
    }
    const tiles = L.tileLayer(url, {
      attribution, maxZoom, maxNativeZoom,
      updateWhenIdle: true, updateWhenZooming: false,
      opacity: displayed.current ? 0 : 1,
    });
    const stopCredit = basemap === 'google' ? watchGoogleCredit(map, tiles, setGoogleProblem) : undefined;
    let loaded = false;
    const tileLoaded = () => { loaded = true; };
    const reveal = () => {
      if (!loaded) return;
      const previous = displayed.current;
      displayed.current = { tiles, stopCredit };
      tiles.setOpacity(1);
      if (previous && previous.tiles !== tiles) {
        previous.stopCredit?.();
        previous.tiles.remove();
      }
    };
    tiles.on('tileload', tileLoaded);
    tiles.on('load', reveal);
    tiles.addTo(map);
    return () => {
      tiles.off('tileload', tileLoaded);
      tiles.off('load', reveal);
      if (displayed.current?.tiles !== tiles) {
        stopCredit?.();
        tiles.remove();
      }
    };
  }, [map, basemap, tileRetry]);

  return <div className="relative size-full">
    <div ref={container} aria-label="Project map" className="size-full bg-field" />
    {googleProblem && <Notice tone={googleProblem === 'no-imagery' ? 'warn' : 'error'}
      action={<div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" onClick={() => setTileRetry(value => value + 1)}>Retry imagery</Button>
        {onBasemapChange && <Button size="sm" variant="secondary" onClick={() => onBasemapChange('satellite')}>Use Satellite</Button>}
      </div>}
      className="absolute bottom-[calc(2.5rem+var(--map-inset-bottom,0px))] left-1/2 z-[1000] max-w-[90%] -translate-x-1/2 shadow-lg">
      {GOOGLE_PROBLEMS[googleProblem]}
    </Notice>}
    {map && <MapContext.Provider value={map}>{children}</MapContext.Provider>}
  </div>;
}
