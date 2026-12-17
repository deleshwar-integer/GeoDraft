import { useEffect, useRef, type MutableRefObject } from 'react';
import L from 'leaflet';
import { fitCorner } from '../lib/corner-fit';
import type { LngLat } from '../../../shared/types/geo';
import { featureStyle } from '../../layers';
import { useMap } from '../../map';
import { toLatLngs } from '../lib/leaflet-helpers';
import type { EditorLine } from '../lib/types';
import { useEditor } from '../state/EditorProvider';
import { useLatest } from './useLatest';

const SELECTED_COLOR = '#ff00d4';

function closestCutPoint(map: L.Map, points: LngLat[], cursor: L.Point) {
  const zoom = map.getZoom();
  const projected = points.map(([lng, lat]) => map.project([lat, lng], zoom));
  let hit: { position: { segment: number; fraction: number }; point: LngLat } | undefined;
  let best = Infinity;
  for (let segment = 0; segment < projected.length - 1; segment++) {
    const a = projected[segment];
    const delta = projected[segment + 1].subtract(a);
    const lengthSquared = delta.x ** 2 + delta.y ** 2;
    if (!lengthSquared) continue;
    const offset = cursor.subtract(a);
    const fraction = Math.max(0, Math.min(1, (offset.x * delta.x + offset.y * delta.y) / lengthSquared));
    const distance = cursor.distanceTo(a.add(delta.multiplyBy(fraction)));
    if (distance >= best) continue;
    best = distance;
    const [start, end] = [points[segment], points[segment + 1]];
    hit = { position: { segment, fraction }, point: [
      start[0] + (end[0] - start[0]) * fraction,
      start[1] + (end[1] - start[1]) * fraction,
    ] };
  }
  return hit;
}

export interface LineEntry {
  line: EditorLine;
  polyline: L.Polyline;
  selected: boolean;
}

export type LineRegistry = MutableRefObject<Map<string, LineEntry>>;

function lineStyle(line: EditorLine, selected: boolean): L.PolylineOptions {
  const style = featureStyle(line.layer, line.properties);
  return selected
    ? { color: SELECTED_COLOR, weight: 1.5, opacity: 1, dashArray: '' }
    : { color: style.color, weight: 1.5, opacity: 0.95, dashArray: style.dashArray ?? '' };
}

/** Draws the editable lines on the map and lets the select tool pick and cut them. Returns the lines drawn. */
export function useEditableLines(visible: ReadonlySet<string>, active: boolean): LineRegistry {
  const map = useMap();
  const { state, dispatch } = useEditor();
  const latest = useLatest(state);
  const activeRef = useLatest(active);
  const entries = useRef(new Map<string, LineEntry>());
  const group = useRef<L.LayerGroup | null>(null);
  const renderer = useRef<L.Canvas | null>(null);

  useEffect(() => {
    const lines = entries.current;
    group.current = L.layerGroup().addTo(map);
    // A separate canvas with a wide hit area makes thin lines easy to click.
    renderer.current = L.canvas({ tolerance: 6 });
    return () => {
      group.current?.remove();
      group.current = null;
      renderer.current?.remove();
      renderer.current = null;
      lines.clear();
    };
  }, [map]);

  const { doc, selection, cutStart, cornerPicks, cornerRadiusFt, culEditingId, tool } = state;
  useEffect(() => {
    if (!active || !cornerPicks.length) return;
    const overlay = L.layerGroup().addTo(map);
    for (const { point: [lng, lat] } of cornerPicks) {
      L.circleMarker([lat, lng], { radius: 5, color: '#111827', fillColor: SELECTED_COLOR, fillOpacity: 1, interactive: false }).addTo(overlay);
    }
    const fit = fitCorner(doc, cornerPicks, cornerRadiusFt);
    if (fit?.arc.length) L.polyline(toLatLngs(fit.arc), { color: SELECTED_COLOR, weight: 1.5, interactive: false }).addTo(overlay);
    return () => { overlay.remove(); };
  }, [map, active, doc, cornerPicks, cornerRadiusFt]);
  useEffect(() => {
    if (!active || !cutStart) return;
    const [lng, lat] = cutStart.point;
    const marker = L.circleMarker([lat, lng], {
      radius: 5, color: '#111827', weight: 2, fillColor: SELECTED_COLOR, fillOpacity: 1, interactive: false,
    }).addTo(map);
    return () => { marker.remove(); };
  }, [map, active, cutStart]);
  useEffect(() => {
    const target = group.current;
    if (!target) return;
    const touched = new Set([...selection.lineIds, ...Object.keys(selection.vertices)]);
    const shown = new Set<string>();

    for (const id of doc.order) {
      const line = doc.lines[id];
      if (!visible.has(line.layer)) continue;
      if(tool==='cul-de-sac' && culEditingId && (id===culEditingId
        || (doc.lines[culEditingId]?.properties.source_line_ids as string[] | undefined)?.includes(id))) continue;
      shown.add(id);
      const selected = touched.has(id) || cutStart?.lineId === id;
      let entry = entries.current.get(id);
      if (!entry) {
        const polyline = L.polyline(toLatLngs(line.points), { ...lineStyle(line, selected), renderer: renderer.current ?? undefined });
        polyline.on('click', (event: L.LeafletMouseEvent) => {
          const current = latest.current;
          if (!activeRef.current || (current.tool === 'draw' || current.tool === 'replica')) return;
          L.DomEvent.stopPropagation(event);
          if (current.tool === 'cul-de-sac') {
            if (current.culPicks.length === 2) dispatch({ type: 'cul-point', point: [event.latlng.lng,event.latlng.lat] });
            else {
              const hit = closestCutPoint(map,current.doc.lines[id].points,map.project(event.latlng));
              if (hit) dispatch({type:'cul-pick',pick:{lineId:id,segment:hit.position.segment,point:hit.point}});
            }
            return;
          }
          if (current.tool === 'corner') {
            const hit = closestCutPoint(map, current.doc.lines[id].points, map.project(event.latlng));
            if (hit) dispatch({ type: 'corner-pick', pick: { lineId: id, segment: hit.position.segment, point: hit.point } });
            return;
          }
          if (current.tool === 'cut') {
            if (current.cutStart && current.cutStart.lineId !== id) return;
            const line = current.doc.lines[id];
            const hit = line && closestCutPoint(map, line.points, map.project(event.latlng));
            if (hit) dispatch({ type: 'cut-point', lineId: id, ...hit });
            return;
          }
          dispatch({ type: 'select-line', id, additive: event.originalEvent.shiftKey });
        });
        target.addLayer(polyline);
        entry = { line, polyline, selected };
        entries.current.set(id, entry);
      } else {
        if (entry.line !== line) {
          entry.polyline.setLatLngs(toLatLngs(line.points));
          entry.line = line;
        }
        if (entry.selected !== selected) {
          entry.polyline.setStyle(lineStyle(line, selected));
          entry.selected = selected;
        }
      }
      if (selected) entry.polyline.bringToFront();
    }

    for (const [id, entry] of entries.current) {
      if (shown.has(id)) continue;
      target.removeLayer(entry.polyline);
      entries.current.delete(id);
    }
  }, [map, doc, selection, cutStart, visible, dispatch, latest, activeRef, culEditingId, tool]);

  return entries;
}
