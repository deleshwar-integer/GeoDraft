import type L from 'leaflet';

/**
 * The editor's own map layers, from bottom to top. Each has a canvas of its own, so drawing in one redraws nothing in
 * another. The numbers put them above the read-only layers (Leaflet's overlay pane, 400) whichever arrives first, and
 * below the drag handles (marker pane, 600).
 */
const PANES = { 'gd-draft-lines': 420, 'gd-drag-preview': 450 } as const;

export function editorPane(map: L.Map, name: keyof typeof PANES): HTMLElement {
  const pane = map.getPane(name) ?? map.createPane(name);
  pane.style.zIndex = String(PANES[name]);
  return pane;
}
