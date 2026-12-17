import L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';
import { toLatLngs } from '../lib/leaflet-helpers';
import { editorPane } from './panes';

const PANE = 'gd-drag-preview';

/** A committed line as the map draws it. */
export interface CommittedLine {
  polyline: L.Polyline;
}

/**
 * Draws the lines being dragged on a canvas of their own. The committed lines share one canvas, where moving one line
 * redraws every neighbour it overlaps. Here a move redraws only the preview, and the committed line is hidden until
 * the preview is cleared, so it never shows twice.
 */
export class DragPreview {
  private readonly renderer: L.Canvas;
  private readonly shown = new Map<string, { preview: L.Polyline; committed: L.Polyline; opacity: number | undefined }>();
  private readonly map: L.Map;
  private readonly committed: ReadonlyMap<string, CommittedLine>;

  constructor(map: L.Map, committed: ReadonlyMap<string, CommittedLine>) {
    this.map = map;
    this.committed = committed;
    // The canvas covers the whole map and stays after a drag. Clicks must reach the lines under it.
    editorPane(map, PANE).style.pointerEvents = 'none';
    this.renderer = L.canvas({ pane: PANE });
  }

  /** Show a line with these points in place of its committed shape. Lines that are not on the map are ignored. */
  show(id: string, points: readonly LngLat[]) {
    const current = this.shown.get(id);
    if (current) {
      current.preview.setLatLngs(toLatLngs(points));
      return;
    }
    const line = this.committed.get(id)?.polyline;
    if (!line) return;
    const preview = L.polyline(toLatLngs(points), { ...line.options, pane: PANE, renderer: this.renderer, interactive: false }).addTo(this.map);
    this.shown.set(id, { preview, committed: line, opacity: line.options.opacity });
    line.setStyle({ opacity: 0 });
  }

  /** Remove the preview and show the committed lines again. */
  clear() {
    for (const { preview, committed, opacity } of this.shown.values()) {
      preview.remove();
      committed.setStyle({ opacity });
    }
    this.shown.clear();
  }

  dispose() {
    this.clear();
    this.renderer.remove();
  }
}
