import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SavedView as View } from '../../../../shared/projects/project-api';
import { useBoundaryBounds, useLayers } from '../../../modules/layers';
import { useMap, type BasemapId } from '../../../modules/map';
import { saveView, useProjects } from '../../../modules/projects';
import { useRun } from '../../../modules/run';
import { useSections, WHOLE_DRAWING } from '../../../modules/sections';

/** Long enough that panning and zooming are sent once they are over. */
const SETTLE_MS = 1000;
/** The map rounds to whole pixels when its panels change size. Saving that would move the drawing a little every time it is opened. */
const SAME_PLACE_PX = 2;

/** Opens a drawing where this person left it, and remembers where they are now. */
export function SavedView({ basemap, step }: { basemap: BasemapId; step: string }) {
  const map = useMap(), { drawingId, runId, view } = useRun(), { available } = useProjects(), { runId: layersRunId, layers } = useLayers(), { view: sections } = useSections();
  // Before the boundary is there, the map still shows the place from before.
  const placed = !!useBoundaryBounds() && layersRunId === runId;
  const [moves, setMoves] = useState(0);
  const unsent = useRef<{ id: string; view: View } | null>(null), sent = useRef<View | null>(null);

  useLayoutEffect(() => {
    if (view) map.setView([view.center[1], view.center[0]], view.zoom, { animate: false });
  }, [map, view]);

  useEffect(() => {
    // A hidden map has no size, and what it reports then is not where the person was looking.
    const moved = () => { if (map.getContainer().clientWidth) setMoves(count => count + 1); };
    map.on('moveend', moved);
    return () => { map.off('moveend', moved); };
  }, [map]);

  // Closing the page, or opening another drawing, must not lose the last second.
  const [flush] = useState(() => () => {
    if (unsent.current) saveView(unsent.current.id, unsent.current.view);
    unsent.current = null;
  });
  useEffect(() => {
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [flush]);
  useEffect(() => {
    sent.current = view;
    return flush;
  }, [drawingId, view, flush]);

  useEffect(() => {
    if (!available || !drawingId || !placed || !map.getContainer().clientWidth) return;
    const { lng, lat } = map.getCenter();
    const now: View = { center: [lng, lat], zoom: map.getZoom(), basemap, layers: layers.filter(layer => layer.enabled).map(layer => layer.entry.name), step, sections };
    const last = sent.current;
    const pixels = ({ center }: View) => map.project([center[1], center[0]], now.zoom);
    if (last && last.zoom === now.zoom && last.basemap === basemap && last.step === step && String(last.layers) === String(now.layers) && JSON.stringify(last.sections ?? WHOLE_DRAWING) === JSON.stringify(sections)
      && pixels(last).distanceTo(pixels(now)) <= SAME_PLACE_PX) {
      unsent.current = null;
      return;
    }
    unsent.current = { id: drawingId, view: now };
    const timer = setTimeout(() => { sent.current = now; flush(); }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [available, drawingId, placed, map, moves, basemap, layers, step, sections, flush]);

  return null;
}
