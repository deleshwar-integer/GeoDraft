import { useEffect } from 'react';
import '../styles/drafting.css';
import { useMap } from '../../map';
import { useWantedRun, useWorkspace } from '../state/SmartDraftingProvider';
import { paintCadBase } from './cad-base';
import { CanvasOverlay } from './overlay';
import { MapView } from './view';

/**
 * The drawing area with its X and Y grid, under everything else on the map. The basemap's pictures lie on top of it, so it
 * shows when they are switched off, and by itself where they cannot be loaded. Place it inside MapCanvas.
 */
export function CadBaseLayer({ shown }: { shown: boolean }) {
  const map = useMap(), { workspace, run } = useWorkspace();
  useWantedRun(shown);
  useEffect(() => {
    const container = map.getContainer();
    container.classList.toggle('cad-view', shown);
    return () => container.classList.remove('cad-view');
  }, [map, shown]);
  useEffect(() => {
    // Leaflet's own panes start at 200 inside a pane at 400, so 0 is below the basemap.
    const base = new CanvasOverlay(map, 0, brush => paintCadBase(brush, new MapView(map, workspace.drawing().frame), workspace, getComputedStyle(base.canvas)));
    base.canvas.classList.add('cad-base');
    const theme = new MutationObserver(base.request), system = window.matchMedia('(prefers-color-scheme: dark)');
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    system.addEventListener('change', base.request);
    return () => { theme.disconnect(); system.removeEventListener('change', base.request); base.dispose(); };
  }, [map, workspace, run]);
  return null;
}
