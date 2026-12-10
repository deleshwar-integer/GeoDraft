import { useEffect } from 'react';
import L from 'leaflet';
import { snapVertex } from '../lib/snap-vertex';
import { midpoint } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { useMap } from '../../map';
import { touchedLineIds } from '../lib/document-ops';
import { fittedArcInterior, MAX_MIDPOINT_LINES, MAX_VERTEX_HANDLES } from '../lib/handles';
import { toLatLngs, toLngLat } from '../lib/leaflet-helpers';
import type { VertexSelection } from '../lib/types';
import { useEditor } from '../state/EditorProvider';
import type { LineRegistry } from './useEditableLines';

const vertexIcon = (selected: boolean) => L.divIcon({
  className: selected ? 'gd-vertex gd-vertex--selected' : 'gd-vertex',
  iconSize: [12, 12],
});
const midpointIcon = L.divIcon({ className: 'gd-midpoint', iconSize: [9, 9] });

/** Draggable point handles and bend handles for the selected lines. */
export function useVertexHandles(lines: LineRegistry, visible: ReadonlySet<string>, active: boolean) {
  const map = useMap();
  const { state, dispatch } = useEditor();
  const { doc, selection, tool } = state;

  useEffect(() => {
    if (!active || tool !== 'select') return;
    const ids = touchedLineIds(selection).filter(id => doc.lines[id] && visible.has(doc.lines[id].layer));
    const arcInteriors = new Map(ids.map(id => [id, fittedArcInterior(doc.lines[id])]));
    const total = ids.reduce((sum, id) => sum + doc.lines[id].points.length - arcInteriors.get(id)!.size, 0);
    if (!ids.length || total > MAX_VERTEX_HANDLES) return;

    const vertexGroup = L.layerGroup().addTo(map);
    const midpointGroup = L.layerGroup().addTo(map);
    const markers = new Map<string, L.Marker>();
    const key = (id: string, index: number) => `${id}:${index}`;

    function previewLine(id: string, moved: Map<number, LngLat>) {
      const entry = lines.current.get(id);
      if (!entry) return;
      entry.polyline.setLatLngs(toLatLngs(entry.line.points.map((point, index) => moved.get(index) ?? point)));
    }

    for (const id of ids) {
      const line = doc.lines[id];
      const selectedHere = new Set(selection.vertices[id] ?? []);
      const interior = arcInteriors.get(id)!;

      line.points.forEach(([lng, lat], index) => {
        const selected = selectedHere.has(index);
        if (interior.has(index) && !selected) return;
        const marker = L.marker([lat, lng], {
          icon: vertexIcon(selected), draggable: true, keyboard: false, bubblingMouseEvents: false,
          zIndexOffset: selected ? 1000 : 500,
        }).addTo(vertexGroup);
        markers.set(key(id, index), marker);

        let group: VertexSelection = {};
        let origin: L.LatLng = marker.getLatLng();

        marker.on('click', (event: L.LeafletMouseEvent) => {
          dispatch({ type: 'select-vertex', lineId: id, index, additive: event.originalEvent.shiftKey });
        });
        marker.on('contextmenu', (event: L.LeafletMouseEvent) => {
          L.DomEvent.preventDefault(event.originalEvent);
          dispatch({ type: 'delete-vertex', lineId: id, index });
        });
        marker.on('dragstart', () => {
          origin = marker.getLatLng();
          // Dragging a selected point moves the whole selection. Any other point moves alone.
          group = selectedHere.has(index) ? selection.vertices : { [id]: [index] };
          map.removeLayer(midpointGroup);
        });
        marker.on('drag', () => {
          const here = marker.getLatLng();
          const dLng = here.lng - origin.lng;
          const dLat = here.lat - origin.lat;
          for (const [lineId, indexes] of Object.entries(group)) {
            const moved = new Map<number, LngLat>();
            for (const vertex of indexes) {
              const [x, y] = doc.lines[lineId].points[vertex];
              moved.set(vertex, [x + dLng, y + dLat]);
              if (vertex !== index || lineId !== id) markers.get(key(lineId, vertex))?.setLatLng([y + dLat, x + dLng]);
            }
            previewLine(lineId, moved);
          }
        });
        marker.on('dragend', () => {
          const here = marker.getLatLng();
          const point = snapVertex(map, doc, visible, here, new Set(Object.keys(group)));
          const [lng, lat] = point ?? toLngLat(here);
          dispatch({
            type: 'translate', vertices: group, dLng: lng - origin.lng, dLat: lat - origin.lat,
            anchor: point ? { lineId: id, index, point } : undefined,
          });
          if (!selectedHere.has(index)) dispatch({ type: 'select-vertex', lineId: id, index, additive: false });
        });
      });

      if (ids.length > MAX_MIDPOINT_LINES) continue;
      for (let segment = 0; segment < line.points.length - 1; segment++) {
        if (interior.has(segment) || interior.has(segment + 1)) continue;
        const [lng, lat] = midpoint(line.points[segment], line.points[segment + 1]);
        const handle = L.marker([lat, lng], {
          icon: midpointIcon, draggable: true, keyboard: false, bubblingMouseEvents: false, zIndexOffset: 400,
        }).addTo(midpointGroup);
        // Dragging a bend handle previews the new vertex, and dropping it adds the vertex.
        handle.on('drag', () => {
          const entry = lines.current.get(id);
          if (!entry) return;
          const bent = [...line.points.slice(0, segment + 1), toLngLat(handle.getLatLng()), ...line.points.slice(segment + 1)];
          entry.polyline.setLatLngs(toLatLngs(bent));
        });
        handle.on('dragend', () => {
          const here = handle.getLatLng();
          const point = snapVertex(map, doc, visible, here, new Set([id])) ?? toLngLat(here);
          dispatch({ type: 'insert-vertex', lineId: id, after: segment, point });
        });
        handle.on('click', () => dispatch({ type: 'insert-vertex', lineId: id, after: segment, point: [lng, lat] }));
      }
    }

    return () => {
      vertexGroup.remove();
      midpointGroup.remove();
    };
  }, [map, doc, selection, tool, visible, lines, dispatch, active]);
}
