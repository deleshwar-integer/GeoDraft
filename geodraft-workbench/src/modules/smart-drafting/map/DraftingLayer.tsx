import { useEffect, useRef, useState } from 'react';
import '../styles/drafting.css';
import type L from 'leaflet';
import { useMap } from '../../map';
import { handleKey } from '../lib/keyboard';
import { SHORTCUTS } from '../lib/shortcuts';
import { useDraftedLayers, useWorkspace } from '../state/SmartDraftingProvider';
import type { ViewPort } from '../state/workspace';
import { CanvasOverlay } from './overlay';
import { paintCursor, paintObjects, paintScene } from './painter';
import { attachPointer } from './pointer';
import { SnapMenu } from './SnapMenu';
import { MapView, type Pixel } from './view';

const NAMES = Object.fromEntries(SHORTCUTS.map(({ action, name }) => [action, name]));
const VIEWS_KEPT = 20;

/** Edited outlines and dimensions, in every step. Place it inside MapCanvas. */
export function DraftedObjects() {
  const map = useMap(), { workspace, status, revision } = useWorkspace(), layers = useDraftedLayers();
  const overlay = useRef<CanvasOverlay | null>(null), shown = layers.size > 0 && status === 'ready', current = useRef(layers);
  useEffect(() => { current.current = layers; overlay.current?.request(); }, [layers, revision]);
  useEffect(() => {
    if (!shown) return;
    const view = new MapView(map, workspace.drawing().frame);
    const canvas = overlay.current = new CanvasOverlay(map, 430, brush => paintObjects(brush, view, workspace, current.current));
    return () => { canvas.dispose(); overlay.current = null; };
  }, [map, workspace, shown]);
  return null;
}

/** The drafting session on the map: crosshair, snaps, grips, previews and findings. Place it inside MapCanvas. */
export function DraftingLayer({ active }: { active: boolean }) {
  const map = useMap(), { workspace, status } = useWorkspace(), [menu, setMenu] = useState<Pixel | null>(null);
  const drafting = active && status === 'ready';

  useEffect(() => {
    if (!drafting) return;
    const { session, store, checks, input } = workspace, container = map.getContainer(), view = new MapView(map, workspace.drawing().frame);
    const scene = new CanvasOverlay(map, 440, brush => paintScene(brush, view, workspace));
    const pointer = new CanvasOverlay(map, 445, brush => paintCursor(brush, view, workspace, session.getCursor(), input.typed));
    const both = () => { scene.request(); pointer.request(); };
    const stops = [session.subscribe(both), store.subscribe(both), checks.store.subscribe(scene.request), session.subscribeCursor(pointer.request), input.store.subscribe(pointer.request)];

    const views: { center: L.LatLng; zoom: number }[] = [];
    let current = { center: map.getCenter(), zoom: map.getZoom() }, returning = false;
    const remember = () => {
      if (!returning) views.splice(0, Math.max(0, views.push(current) - VIEWS_KEPT));
      returning = false;
      current = { center: map.getCenter(), zoom: map.getZoom() };
    };
    map.on('moveend', remember);
    const port: ViewPort = {
      zoom(target) {
        if (target === 'in') map.zoomIn();
        else if (target === 'out') map.zoomOut();
        else if (target === 'previous') {
          const last = views.pop();
          if (!last) return;
          returning = true;
          map.setView(last.center, last.zoom);
        } else view.fit(target);
      },
      regenerate: both,
      area: () => view.area(),
    };
    workspace.view = port;

    const detach = attachPointer(container, {
      view, workspace, onSnapMenu: at => { if (session.getState().prompt?.accepts.includes('point')) setMenu(at); else session.say('The snap menu is for picking a point. Start a command first.'); }, onPress: () => setMenu(null),
    });
    const onKey = (event: KeyboardEvent) => {
      if (!handleKey(workspace, event, NAMES)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    window.addEventListener('keydown', onKey, true);
    container.classList.add('drafting-active');
    map.keyboard.disable();
    map.doubleClickZoom.disable();
    return () => {
      stops.forEach(stop => stop());
      scene.dispose();
      pointer.dispose();
      detach();
      map.off('moveend', remember);
      window.removeEventListener('keydown', onKey, true);
      container.classList.remove('drafting-active');
      map.keyboard.enable();
      map.doubleClickZoom.enable();
      if (workspace.view === port) workspace.view = null;
      setMenu(null);
    };
  }, [map, workspace, drafting]);

  return menu && drafting ? <SnapMenu at={menu} onClose={() => setMenu(null)} /> : null;
}
