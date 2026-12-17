import type L from 'leaflet';
import { getGoogleCopyright } from '../api/google-api';
import { viewportParams } from './google-viewport';

const REFRESH_DELAY_MS = 400;
const BASE_CREDIT = 'Google Maps';

/** Why Google tiles are missing: Google has none for the place, or the key or the service is at fault. */
export type GoogleProblem = 'no-imagery' | 'unavailable';

export const GOOGLE_PROBLEMS: Record<GoogleProblem, string> = {
  'no-imagery': 'Google has no satellite imagery for this area at this zoom. Zoom out, or pick another basemap.',
  unavailable: 'Google imagery could not load. Retry imagery, or choose another basemap.',
};

/**
 * Shows Google's required credit line for the imagery in view, and reports why tiles are missing. Call the returned
 * function to stop.
 */
export function watchGoogleCredit(map: L.Map, tiles: L.TileLayer, onProblem: (problem: GoogleProblem | null) => void) {
  let credit = BASE_CREDIT;
  map.attributionControl.addAttribution(credit);
  let timer: number | undefined;
  let request: AbortController | undefined;
  let retryTimer: number | undefined;
  let retries = 0;
  let stopped = false;
  const retryTiles = () => {
    if (stopped || retries >= 2 || retryTimer !== undefined) return;
    const delay = retries++ === 0 ? 500 : 1500;
    retryTimer = window.setTimeout(() => {
      retryTimer = undefined;
      if (!stopped) {
        for (const tile of failedTiles) {
          if (tile.isConnected) tile.src = tile.src;
        }
      }
    }, delay);
  };

  const show = (text: string) => {
    map.attributionControl.removeAttribution(credit);
    credit = text;
    map.attributionControl.addAttribution(credit);
  };
  const refresh = () => {
    request?.abort();
    const current = request = new AbortController();
    getGoogleCopyright(viewportParams(map.getBounds(), map.getZoom()), current.signal)
      .then(copyright => show(`${BASE_CREDIT} | ${copyright}`))
      // The credit keeps its last text: a failed lookup must not take the map down.
      .catch(() => undefined);
  };
  const schedule = () => {
    retries = 0;
    window.clearTimeout(retryTimer);
    retryTimer = undefined;
    window.clearTimeout(timer);
    timer = window.setTimeout(refresh, REFRESH_DELAY_MS);
  };
  const failedTiles = new Set<HTMLImageElement>();
  let batch = 0;
  let loadedTile = false;
  let failedSource: string | undefined;
  let tileProbe: AbortController | undefined;

  const loading = () => {
    batch++;
    failedTiles.clear();
    tileProbe?.abort();
    loadedTile = false;
    failedSource = undefined;
    onProblem(null);
  };
  const loaded = (event: L.TileEvent) => {
    failedTiles.delete(event?.tile as HTMLImageElement);
    loadedTile = true;
    window.clearTimeout(retryTimer);
    retryTimer = undefined;
    tileProbe?.abort();
    onProblem(null);
  };
  const failed = (event: L.TileErrorEvent) => {
    failedSource ??= event.tile.src;
    failedTiles.add(event.tile);
  };
  // Only diagnose a batch that finished without loading any imagery.
  const finished = () => {
    if (loadedTile || !failedSource) return;
    const currentBatch = batch;
    const probe = tileProbe = new AbortController();
    const report = (problem: GoogleProblem | null) => {
      if (!probe.signal.aborted && currentBatch === batch && !loadedTile) onProblem(problem);
    };
    fetch(failedSource, { signal: probe.signal })
      .then(response => {
        if (probe.signal.aborted || currentBatch !== batch || loadedTile) return;
        // A successful diagnostic fetch does not replace Leaflet's failed image.
        // Redraw the actual tile layer, and keep recovery attempts bounded per view.
        report(response.status === 404 ? 'no-imagery' : 'unavailable');
        if (response.ok || response.status >= 500 || response.status === 429) retryTiles();
      })
      .catch(() => {
        if (probe.signal.aborted || currentBatch !== batch || loadedTile) return;
        report('unavailable');
        retryTiles();
      });
  };

  map.on('moveend', schedule);
  tiles.on('tileerror', failed);
  tiles.on('loading', loading);
  tiles.on('tileload', loaded);
  tiles.on('load', finished);
  schedule();

  return () => {
    stopped = true;
    window.clearTimeout(retryTimer);
    window.clearTimeout(timer);
    request?.abort();
    map.off('moveend', schedule);
    tileProbe?.abort();
    tiles.off('tileerror', failed);
    tiles.off('loading', loading);
    tiles.off('tileload', loaded);
    tiles.off('load', finished);
    map.attributionControl.removeAttribution(credit);
    onProblem(null);
  };
}
