import { useEffect, useState } from 'react';
import { Spinner } from '../../../../shared/ui';
import { loadingMessage } from '../../lib/loading-status';
import { useLayers } from '../../state/LayersProvider';

/** A notice on the map while switched-on layers load, so a run that has finished never looks frozen. */
export function LayerLoadingStatus() {
  const { layers } = useLayers();
  const message = loadingMessage(layers);
  const active = message !== null;
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!active) return;
    const timer = setInterval(() => setSeconds(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active]);
  if (!message) return null;
  return <div role="status" aria-live="polite"
    className="geodraft-map-toolbar pointer-events-none absolute bottom-[calc(1.5rem+var(--map-inset-bottom,0px))] left-1/2 z-[1000] flex -translate-x-1/2 items-center gap-2 rounded-xl border border-edge bg-panel px-3 py-2 text-sm shadow-lg">
    <Spinner label="Loading map layers" />
    <span>{message}</span>
    {seconds >= 2 && <span className="tabular-nums text-muted">{seconds}s</span>}
  </div>;
}
