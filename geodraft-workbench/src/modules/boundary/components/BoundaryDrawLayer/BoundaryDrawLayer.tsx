import { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { LngLat } from '../../../../shared/types/geo';
import { useMap } from '../../../map';
import { drawnBoundary } from '../../lib/parse-boundary';
import { useBoundary } from '../../state/BoundaryProvider';

const PREVIEW_STYLE: L.PathOptions = { color: '#38bdf8', weight: 1.5, dashArray: '6 6', fillOpacity: 0.08, interactive: false };
const DRAFT_STYLE: L.PathOptions = { color: '#facc15', weight: 1.5, interactive: false };

interface BoundaryDrawLayerProps {
  /** Draw the chosen boundary on the map. Turn off once a run shows its own boundary layer. */
  showPreview: boolean;
}

/** Map layer for the project boundary: previews the chosen area and lets the engineer draw one. */
export function BoundaryDrawLayer({ showPreview }: BoundaryDrawLayerProps) {
  const map = useMap();
  const { boundary, drawing, fitRequest, setBoundary, stopDrawing } = useBoundary();
  const outlineRef = useRef<L.Polygon | null>(null);

  useEffect(() => {
    if (!showPreview || !boundary?.rings) return;
    const outline = L.polygon(boundary.rings.map(ring => ring.map(([lng, lat]): L.LatLngTuple => [lat, lng])), PREVIEW_STYLE).addTo(map);
    outlineRef.current = outline;
    // An outline the engineer just drew or typed is already in view. A file or a field location may be anywhere.
    if (boundary.source !== 'drawn') map.fitBounds(outline.getBounds(), { padding: [24, 24], maxZoom: 18 });
    return () => { outline.remove(); outlineRef.current = null; };
  }, [map, boundary, showPreview]);

  // "Preview DA boundary" zooms to the outline on request, whatever its source.
  useEffect(() => {
    if (fitRequest > 0 && outlineRef.current) map.fitBounds(outlineRef.current.getBounds(), { padding: [24, 24], maxZoom: 18 });
  }, [map, fitRequest]);

  useEffect(() => {
    if (!drawing) return;
    const corners: LngLat[] = [];
    let cursor: LngLat | null = null;
    const path = L.polyline([], DRAFT_STYLE).addTo(map);
    const dots = L.layerGroup().addTo(map);
    const container = map.getContainer();
    container.style.cursor = 'crosshair';
    map.doubleClickZoom.disable();

    function redraw() {
      const line = cursor ? [...corners, cursor] : corners;
      path.setLatLngs(line.map(([lng, lat]): L.LatLngTuple => [lat, lng]));
      dots.clearLayers();
      corners.forEach(([lng, lat]) => L.circleMarker([lat, lng], { ...DRAFT_STYLE, radius: 4, fillOpacity: 1 }).addTo(dots));
    }
    function finish() {
      // A double-click also fires two clicks at one spot, so drop repeated corners first.
      const distinct = corners.filter((corner, index) => index === 0 || corner[0] !== corners[index - 1][0] || corner[1] !== corners[index - 1][1]);
      if (distinct.length >= 3) setBoundary(drawnBoundary(distinct));
    }
    // Clicking a repeated copy of the world gives a longitude past 180; wrap it back so the corner is a real one.
    const onClick = (event: L.LeafletMouseEvent) => { const { lng, lat } = event.latlng.wrap(); corners.push([lng, lat]); redraw(); };
    const onMove = (event: L.LeafletMouseEvent) => { cursor = [event.latlng.lng, event.latlng.lat]; redraw(); };
    const onUndo = (event: L.LeafletMouseEvent) => { L.DomEvent.preventDefault(event.originalEvent); corners.pop(); redraw(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(event.target.tagName)) return;
      if (event.key === 'Enter') finish();
      else if (event.key === 'Escape') stopDrawing();
      else if (event.key === 'Backspace') { corners.pop(); redraw(); }
    };

    map.on('click', onClick).on('mousemove', onMove).on('dblclick', finish).on('contextmenu', onUndo);
    window.addEventListener('keydown', onKey);
    return () => {
      map.off('click', onClick).off('mousemove', onMove).off('dblclick', finish).off('contextmenu', onUndo);
      window.removeEventListener('keydown', onKey);
      map.doubleClickZoom.enable();
      container.style.cursor = '';
      path.remove();
      dots.remove();
    };
  }, [map, drawing, setBoundary, stopDrawing]);

  return null;
}
