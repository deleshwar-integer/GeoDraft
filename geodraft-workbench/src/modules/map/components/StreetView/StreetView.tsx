import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, PersonStanding, Ruler } from 'lucide-react';
import { Button, Notice } from '../../../../shared/ui';
import { useStreetViewKey } from '../../hooks/useStreetViewKey';
import { loadGoogleMaps } from '../../lib/google-maps-loader';
import { StreetMeasurement, type StreetMeasurementData } from './StreetMeasurement';
import { useMap } from '../../state/MapContext';

/** How far from a clicked point Google looks for a Street View picture. */
const SEARCH_RADIUS_M = 50;
const MAX_GOOGLE_ZOOM = 21;

const HINT = 'Click on or beside a blue line to see Street View there, or drag the yellow person onto one.';
const authFailure = () => 'Google did not accept the key for the Maps JavaScript API. Enable that API for the key, and allow this '
  + `page's address (${window.location.origin}/*) in Google Cloud.`;

interface View {
  center: google.maps.LatLngLiteral;
  zoom: number;
}

interface Status {
  tone: 'info' | 'error';
  text: string;
}

/**
 * Google Street View over the map, made of Google's own parts: its map with the yellow person and the blue lines
 * where Street View exists, and its panorama viewer. The button sits where the yellow person does on Google Maps.
 */
export function StreetView({ measurement }: { measurement: StreetMeasurementData }) {
  const map = useMap();
  const key = useStreetViewKey();
  const [start, setStart] = useState<View | null>(null);

  if (!key) return null;

  function open() {
    const { lat, lng } = map.getCenter();
    setStart({ center: { lat, lng }, zoom: Math.min(MAX_GOOGLE_ZOOM, Math.round(map.getZoom())) });
  }

  function close(at?: google.maps.LatLngLiteral) {
    setStart(null);
    if (at) map.setView([at.lat, at.lng], map.getZoom(), { animate: false });
  }

  return <>
    {!start && <Button variant="secondary" size="sm"
      className="geodraft-map-toolbar absolute bottom-[calc(2.25rem+var(--map-inset-bottom,0px))] right-3 z-[1000] size-[26px] rounded-md border-edge bg-panel p-0 shadow-lg"
      title="Open Google Street View" aria-label="Open Google Street View" onClick={open}>
      <PersonStanding size={15} className="text-yellow-400" aria-hidden="true" />
    </Button>}
    {start && <StreetViewOverlay apiKey={key} start={start} onClose={close} measurement={measurement} />}
  </>;
}

interface OverlayProps {
  apiKey: string;
  measurement: StreetMeasurementData;
  start: View;
  /** Called with where to centre the map when Street View closes. */
  onClose(at?: google.maps.LatLngLiteral): void;
}

function StreetViewOverlay({ apiKey, start, onClose, measurement }: OverlayProps) {
  const host = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<google.maps.LatLngLiteral | null>(null);
  const [measuring, setMeasuring] = useState(false);
  const googleMap = useRef<google.maps.Map | null>(null);
  const [status, setStatus] = useState<Status>({ tone: 'info', text: 'Loading Google Street View…' });

  useEffect(() => {
    let cancelled = false;
    const listeners: google.maps.MapsEventListener[] = [];
    window.gm_authFailure = () => {
      if (!cancelled) setStatus({ tone: 'error', text: authFailure() });
    };
    loadGoogleMaps(apiKey).then(() => {
      if (cancelled || !host.current) return;
      googleMap.current = createGoogleMap(host.current, start, message => {
        if (!cancelled) setStatus(message);
      });
      const panorama = googleMap.current.getStreetView();
      function updatePosition() {
        if (cancelled) return;
        const point = panorama.getVisible() ? panorama.getPosition() : null;
        setPosition(point?.toJSON() ?? null);
        if (!point) setMeasuring(false);
      }
      listeners.push(panorama.addListener('visible_changed', updatePosition));
      listeners.push(panorama.addListener('position_changed', updatePosition));
      updatePosition();
      setStatus({ tone: 'info', text: HINT });
    }, error => {
      if (!cancelled) setStatus({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    });
    return () => {
      cancelled = true;
      listeners.forEach(listener => listener.remove());
      delete window.gm_authFailure;
      googleMap.current = null;
    };
  }, [apiKey, start]);

  function back() {
    const map = googleMap.current;
    const panorama = map?.getStreetView();
    const at = (panorama?.getVisible() ? panorama.getPosition() : map?.getCenter()) ?? undefined;
    onClose(at && { lat: at.lat(), lng: at.lng() });
  }

  return <div role="dialog" aria-label="Google Street View" className="absolute inset-0 z-[1100] bg-black">
    <div ref={host} className={measuring
      ? "absolute inset-x-0 top-0 h-[45%] md:inset-y-0 md:left-0 md:right-[42%] md:h-auto"
      : "absolute inset-0"} />
    <Button variant="secondary" size="sm" onClick={back}
      className="geodraft-map-toolbar absolute left-3 top-3 z-10 h-10 rounded-xl border-edge bg-panel shadow-lg">
      <ArrowLeft size={16} aria-hidden="true" /> Back to map
    </Button>
    {position && !measuring && <Button variant="secondary" size="sm" onClick={() => setMeasuring(true)}
      className="geodraft-map-toolbar absolute right-3 top-3 z-10 h-10 rounded-xl border-edge bg-panel shadow-lg">
      <Ruler size={16} aria-hidden="true" /> Measure road width
    </Button>}
    {(!position || status.tone === 'error') && <Notice tone={status.tone}
      className="absolute left-1/2 top-16 z-10 max-w-[min(34rem,75%)] -translate-x-1/2 shadow-lg">
      {status.text}
    </Notice>}
    {measuring && position && <StreetMeasurement position={position} data={measurement} onClose={() => setMeasuring(false)} />}
  </div>;
}

function createGoogleMap(element: HTMLElement, start: View, report: (status: Status) => void) {
  const { maps } = google;
  const googleMap = new maps.Map(element, {
    center: start.center, zoom: start.zoom, mapTypeId: 'hybrid', tilt: 0, mapTypeControl: false,
    fullscreenControl: false, clickableIcons: false, gestureHandling: 'greedy',
    // The yellow person: Google's own control, dragged onto the blue lines.
    streetViewControl: true,
  });
  const panorama = googleMap.getStreetView();
  panorama.setOptions({
    enableCloseButton: true, fullscreenControl: false, motionTracking: false, motionTrackingControl: false,
    addressControlOptions: { position: maps.ControlPosition.BOTTOM_CENTER },
  });
  // The blue lines where Street View exists.
  new maps.StreetViewCoverageLayer().setMap(googleMap);
  const service = new maps.StreetViewService();

  googleMap.addListener('click', async ({ latLng }: google.maps.MapMouseEvent) => {
    if (!latLng) return;
    report({ tone: 'info', text: `Looking for Street View within ${SEARCH_RADIUS_M} m of that point.` });
    try {
      const { data } = await service.getPanorama({
        location: latLng, radius: SEARCH_RADIUS_M,
        preference: maps.StreetViewPreference.NEAREST, sources: [maps.StreetViewSource.OUTDOOR],
      });
      const { pano, latLng: at } = data.location ?? {};
      if (!pano || !at) throw Object.assign(new Error('No Street View here.'), { code: 'ZERO_RESULTS' });
      panorama.setPano(pano);
      // Face the point that was clicked.
      panorama.setPov({ heading: maps.geometry.spherical.computeHeading(at, latLng), pitch: 0 });
      panorama.setVisible(true);
      report({ tone: 'info', text: 'Use the arrows in the picture to move along the street.' });
    } catch (error) {
      const none = (error as { code?: string }).code === 'ZERO_RESULTS';
      report({
        tone: 'info',
        text: none
          ? `No Street View within ${SEARCH_RADIUS_M} m of that point. The blue lines show where it exists.`
          : 'Google could not look up Street View just now. Try again.',
      });
    }
  });
  return googleMap;
}
