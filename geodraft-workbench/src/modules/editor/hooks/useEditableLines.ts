import { inlineNames, LINE_NAMES } from '../../layers/lib/inline-line-names';
import { closestCutPoint } from '../lib/closest-line-point';
import { useEffect, useRef, type RefObject } from 'react';
import L from 'leaflet';
import { culDeSacOwners } from '../lib/cul-de-sac';
import { fitCorner } from '../lib/corner-fit';
import type { LngLat } from '../../../shared/types/geo';
import { featureStyle } from '../../layers';
import { useMap } from '../../map';
import { toLatLngs } from '../lib/leaflet-helpers';
import type { EditorLine } from '../lib/types';
import { DragPreview, type CommittedLine } from '../map/drag-preview';
import { editorPane } from '../map/panes';
import { useEditor } from '../state/EditorProvider';
import { useLatest } from './useLatest';

const SELECTED_COLOR = '#ff00d4';


interface LineEntry extends CommittedLine {
  line: EditorLine;
  selected: boolean;
  /** The zoom its style was worked out at. Only ROW, BOC and EOP lines change style with zoom (their name gaps). */
  styledZoom: number;
}

/** How far past the screen a named line still gets its gaps refreshed, as a fraction of the screen. */
const VIEW_PAD = 0.25;

/** Where drags draw themselves. Empty until the map is ready. */
export type DragPreviewRef = RefObject<DragPreview | null>;

function lineStyle(line: EditorLine, selected: boolean, map: L.Map): L.PolylineOptions {
  const style = featureStyle(line.layer, line.properties);
  const pattern = LINE_NAMES[line.layer] && map.getZoom() >= 16 ? inlineNames(line.points.map(([lon, lat]) => {
    const p = map.latLngToLayerPoint([lat, lon]); return [p.x, p.y] as const;
  })).dashArray : undefined;
  return selected
    ? { color: SELECTED_COLOR, weight: 1.5, opacity: 1, dashArray: '' }
    : { color: style.color, weight: 1.5, opacity: 0.95, noClip: !!LINE_NAMES[line.layer], smoothFactor: LINE_NAMES[line.layer] ? 0 : 1, dashArray: pattern ?? style.dashArray ?? '' };
}

/** Draws the editable lines on the map and lets the select tool pick and cut them. Returns the preview drags draw on. */
export function useEditableLines(visible: ReadonlySet<string>, active: boolean): DragPreviewRef {
  const map = useMap();
  const { state, dispatch } = useEditor();
  const latest = useLatest(state);
  const activeRef = useLatest(active);
  const entries = useRef(new Map<string, LineEntry>());
  const group = useRef<L.LayerGroup | null>(null);
  const renderer = useRef<L.Canvas | null>(null);
  useEffect(() => {
    // Once per frame after the view settles, and only for named lines on or near the screen. A line off screen
    // keeps its old gaps until it is scrolled into view, so zooming costs what is visible, not the whole DA.
    let frame = 0;
    const refresh = () => {
      frame = 0;
      const zoom = map.getZoom(), view = map.getBounds().pad(VIEW_PAD);
      for (const entry of entries.current.values()) {
        if (!LINE_NAMES[entry.line.layer] || entry.styledZoom === zoom || !view.intersects(entry.polyline.getBounds())) continue;
        entry.polyline.setStyle(lineStyle(entry.line, entry.selected, map));
        entry.styledZoom = zoom;
      }
    };
    const schedule = () => { frame ||= requestAnimationFrame(refresh); };
    map.on('zoomend moveend', schedule);
    return () => { cancelAnimationFrame(frame); map.off('zoomend moveend', schedule); };
  }, [map]);
  const preview = useRef<DragPreview | null>(null);

  useEffect(() => {
    const lines = entries.current;
    group.current = L.layerGroup().addTo(map);
    editorPane(map, 'gd-draft-lines');
    // A separate canvas with a wide hit area makes thin lines easy to click.
    renderer.current = L.canvas({ pane: 'gd-draft-lines', tolerance: 6 });
    preview.current = new DragPreview(map, lines);
    return () => {
      preview.current?.dispose();
      preview.current = null;
      group.current?.remove();
      group.current = null;
      renderer.current?.remove();
      renderer.current = null;
      lines.clear();
    };
  }, [map]);

  const { doc, selection, cutStart, cornerPicks, cornerRadiusFt, culEditingId, tool, edgeTrace } = state;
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
      if(tool==='trace-edge'&&edgeTrace?.id===id&&edgeTrace.start!==null&&edgeTrace.end!==null) continue;
      if(tool==='cul-de-sac' && culEditingId && (id===culEditingId
        || (doc.lines[culEditingId]?.properties.source_line_ids as string[] | undefined)?.includes(id))) continue;
      shown.add(id);
      const selected = touched.has(id) || cutStart?.lineId === id;
      let entry = entries.current.get(id);
      if (!entry) {
        const polyline = L.polyline(toLatLngs(line.points), { ...lineStyle(line, selected, map), renderer: renderer.current ?? undefined });
        polyline.on('click', (event: L.LeafletMouseEvent) => {
          const current = latest.current;
          if(activeRef.current&&current.tool==='trace-edge'&&!current.edgeTrace){
            L.DomEvent.stopPropagation(event);dispatch({type:'begin-edge-trace',id});return;
          }
          if (!activeRef.current || (current.tool === 'draw' || current.tool === 'replica' || current.tool==='trace-edge')) return;
          L.DomEvent.stopPropagation(event);
          if (current.tool === 'row-offset') {
            if (!current.rowOffset) dispatch({type:'begin-row-offset',id});
            else if (current.doc.lines[id].layer === 'plat_row_edges') dispatch({type:'toggle-row-offset-target',id});
            return;
          }
          if (current.tool === 'road-shift') {
            const hit = closestCutPoint(map, current.doc.lines[id].points, map.project(event.latlng));
            if (hit) dispatch({ type: 'pick-road-shift', id, point: hit.point });
            return;
          }
          if (current.tool === 'cul-de-sac') {
            if(current.culEditApproaches) return;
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
        polyline.on('dblclick',(event:L.LeafletMouseEvent)=>{
          const current=latest.current;
          if(!activeRef.current||current.tool!=='select'||!culDeSacOwners(current.doc).has(id)) return;
          L.DomEvent.stopPropagation(event);
          L.DomEvent.preventDefault(event.originalEvent);

          dispatch({type:'add-local-control',id,point:[event.latlng.lng,event.latlng.lat]});
        });
        target.addLayer(polyline);
        entry = { line, polyline, selected, styledZoom: map.getZoom() };
        entries.current.set(id, entry);
      } else {
        const reshaped = entry.line !== line;
        if (reshaped) {
          entry.polyline.setLatLngs(toLatLngs(line.points));
          entry.line = line;
        }
        // A reshaped named line needs new name gaps at once, not at the next zoom.
        if (entry.selected !== selected || (reshaped && LINE_NAMES[line.layer])) {
          entry.polyline.setStyle(lineStyle(line, selected, map));
          entry.selected = selected;
          entry.styledZoom = map.getZoom();
        }
      }
      if (selected) entry.polyline.bringToFront();
    }

    for (const [id, entry] of entries.current) {
      if (shown.has(id)) continue;
      target.removeLayer(entry.polyline);
      entries.current.delete(id);
    }
  }, [map, doc, selection, cutStart, visible, dispatch, latest, activeRef, culEditingId, tool, edgeTrace]);

  return preview;
}
