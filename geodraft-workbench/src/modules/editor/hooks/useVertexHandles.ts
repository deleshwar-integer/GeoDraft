import { isRoadCenter } from '../lib/boc-alignment';
import { savedCurves } from '../lib/saved-curves';
import { useEffect } from 'react';
import { useMapViewVersion } from '../../map/hooks/useMapViewVersion';
import L from 'leaflet';
import { moveRawEdgeVertices } from '../lib/raw-edge-edit';
import { culDeSacOwners } from '../lib/cul-de-sac';
import { pixelBox, SNAP_RADIUS_PX, snapGeometry } from '../lib/snap-vertex';
import { MEASURED_LAYERS, projectOntoAxis, slideAxis, snapAlongAxis, type Planar, type SlideAxis } from '../lib/axial-move';
import { midpoint } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { useMap } from '../../map';
import { touchedLineIds, translateVertices } from '../lib/document-ops';
import { editingScope } from '../lib/editing-scope';
import { fittedArcInterior, MAX_MIDPOINT_LINES, MAX_VERTEX_HANDLES } from '../lib/handles';
import { toLngLat } from '../lib/leaflet-helpers';
import type { LineIndex } from '../lib/line-index';
import type { VertexSelection } from '../lib/types';
import { trackDrag } from '../map/drag-lifecycle';
import { useEditor } from '../state/EditorProvider';
import type { DragPreviewRef } from './useEditableLines';

const vertexIcon = (selected: boolean) => L.divIcon({
  className: selected ? 'gd-vertex gd-vertex--selected' : 'gd-vertex',
  iconSize: [12, 12],
});
const midpointIcon = L.divIcon({ className: 'gd-midpoint', iconSize: [9, 9] });

/** Draggable point handles and bend handles for the selected lines. */
export function useVertexHandles(preview: DragPreviewRef, index: LineIndex, visible: ReadonlySet<string>, active: boolean) {
  const map = useMap();
  const { state, dispatch } = useEditor();
  const { doc, selection, tool, showVertexPoints } = state;
  const viewVersion = useMapViewVersion(active && showVertexPoints);

  useEffect(() => {
    if (!active || tool !== 'select') return;
    const managed=culDeSacOwners(doc);
    const ids = touchedLineIds(selection).filter(id => doc.lines[id] && visible.has(doc.lines[id].layer) && !managed.has(id));
    const arcInteriors = new Map(ids.map(id => [id, showVertexPoints?new Set<number>():fittedArcInterior(doc.lines[id])]));
    const total = ids.reduce((sum, id) => sum + doc.lines[id].points.length - arcInteriors.get(id)!.size, 0);
    if (!ids.length || (!showVertexPoints&&total > MAX_VERTEX_HANDLES)) return;

    const vertexGroup = L.layerGroup().addTo(map);
    const midpointGroup = L.layerGroup().addTo(map);
    const markers = new Map<string, L.Marker>();
    const key = (id: string, index: number) => `${id}:${index}`;

    for (const id of ids) {
      const line = doc.lines[id];
      const curves = savedCurves(line);
      const selectedHere = new Set(selection.vertices[id] ?? []);
      const interior = arcInteriors.get(id)!;

      let lastShown:L.Point|null=null;
      line.points.forEach(([lng, lat], vertex) => {
        if (curves.some(c => vertex >= c.start && vertex <= c.end)) return;
        const selected = selectedHere.has(vertex);
        if (interior.has(vertex) && !selected) return;
        if(showVertexPoints&&!selected){
          if(!map.getBounds().pad(0.1).contains([lat,lng]))return;
          const screen=map.latLngToContainerPoint([lat,lng]);
          if(lastShown&&screen.distanceTo(lastShown)<8&&vertex!==line.points.length-1)return;
          lastShown=screen;
        }
        const marker = L.marker([lat, lng], {
          icon: vertexIcon(selected), draggable: !isRoadCenter(line), keyboard: false, bubblingMouseEvents: false,
          zIndexOffset: selected ? 1000 : 500,
        }).addTo(vertexGroup);
        if (isRoadCenter(line)) marker.bindTooltip('Use Shift road section to move the centerline, BOC and ROW together');
        markers.set(key(id, vertex), marker);

        const origin = marker.getLatLng();
        let group: VertexSelection = {};
        let scope = doc;
        // ROW, BOC and similar lines slide only along their own direction, so offsets to their neighbours hold.
        // Measured offsets remain protected even while Alt is held.
        let axis: SlideAxis | null = null;
        let planar: Planar | null = null;
        let free = false;
        const held = (here: L.LatLng): L.LatLng => {
          if (!axis || !planar || free) return here;
          const [lng, lat] = planar.toLngLat(projectOntoAxis(axis, planar.toXY(toLngLat(here))));
          return L.latLng(lat, lng);
        };

        marker.on('click', (event: L.LeafletMouseEvent) => {
          dispatch({ type: 'select-vertex', lineId: id, index: vertex, additive: event.originalEvent.shiftKey });
        });
        marker.on('contextmenu', (event: L.LeafletMouseEvent) => {
          L.DomEvent.preventDefault(event.originalEvent);
          dispatch({ type: 'delete-vertex', lineId: id, index: vertex });
        });
        /** Put the other handles of the dragged group at an offset from where they started. */
        const moveGroup = (dLng: number, dLat: number) => {
          for (const [lineId, indexes] of Object.entries(group)) {
            for (const other of indexes) {
              if (lineId === id && other === vertex) continue;
              const [x, y] = doc.lines[lineId].points[other];
              markers.get(key(lineId, other))?.setLatLng([y + dLat, x + dLng]);
            }
          }
        };

        trackDrag(marker, {
          start: () => {
            // Dragging a selected point moves the whole selection. Any other point moves alone.
            group = selectedHere.has(vertex)
              ? Object.fromEntries(Object.entries(selection.vertices).filter(([lineId])=>showVertexPoints||!managed.has(lineId)))
              : { [id]: [vertex] };
            scope = editingScope(doc, Object.keys(group));
            const zoom = map.getZoom();
            planar = {
              toXY: ([lng, lat]) => { const p = map.project([lat, lng], zoom); return [p.x, p.y]; },
              toLngLat: ([x, y]) => toLngLat(map.unproject([x, y], zoom)),
            };
            axis = slideAxis(doc, group, id, vertex, planar);
            free = false;
            map.removeLayer(midpointGroup);
          },
          move: event => {
            free = !MEASURED_LAYERS.has(line.layer) && Boolean(event?.altKey);
            const here = held(marker.getLatLng());
            if (axis && !free) marker.setLatLng(here);
            const dLng = here.lng - origin.lng;
            const dLat = here.lat - origin.lat;
            const moved = showVertexPoints
              ? moveRawEdgeVertices(scope, group, dLng, dLat) : translateVertices(scope, group, dLng, dLat);
            for (const lineId of moved.order) {
              if (moved.lines[lineId] !== scope.lines[lineId]) preview.current?.show(lineId, moved.lines[lineId].points);
            }
            if (!showVertexPoints) moveGroup(dLng, dLat);
          },
          reset: () => {
            preview.current?.clear();
            moveGroup(0, 0);
            midpointGroup.addTo(map);
          },
          drop: event => {
            free = !MEASURED_LAYERS.has(line.layer) && Boolean(event?.altKey);
            const excluded = new Set(Object.keys(group));
            if(showVertexPoints) for(const lineId of Object.keys(group)){
              for(const owner of managed.get(lineId)??[]){
                excluded.add(owner);
                const members=doc.lines[owner]?.properties.source_line_ids;
                if(Array.isArray(members))for(const member of members)if(typeof member==='string')excluded.add(member);
              }
            }
            if (axis && planar && !free) {
              // Snap without leaving the axis: the dragged point lands where the axis meets nearby geometry.
              const slid = projectOntoAxis(axis, planar.toXY(toLngLat(marker.getLatLng())));
              // A vertex beside the axis counts up to the radius away in both directions, so search out to the diagonal.
              const [slidLng, slidLat] = planar.toLngLat(slid);
              const near = index.near(doc, pixelBox(map, L.latLng(slidLat, slidLng), SNAP_RADIUS_PX * Math.SQRT2));
              const [lng, lat] = planar.toLngLat(snapAlongAxis(near, visible, axis, slid, planar, SNAP_RADIUS_PX, excluded) ?? slid);
              dispatch({ type: 'translate', vertices: group, dLng: lng - origin.lng, dLat: lat - origin.lat,
                anchor: { lineId: id, index: vertex, point: [lng, lat] } });
            } else {
              const here = marker.getLatLng();
              const point = snapGeometry(map, index, doc, visible, here, excluded);
              const [lng, lat] = point ?? toLngLat(here);
              dispatch({
                type: 'translate', vertices: group, dLng: lng - origin.lng, dLat: lat - origin.lat,
                anchor: point ? { lineId: id, index: vertex, point } : undefined,
              });
            }
            if (!selectedHere.has(vertex)) dispatch({ type: 'select-vertex', lineId: id, index: vertex, additive: false });
          },
        });
      });

      if (MEASURED_LAYERS.has(line.layer) || ids.length > MAX_MIDPOINT_LINES || (showVertexPoints&&managed.has(id))) continue;
      for (let segment = 0; segment < line.points.length - 1; segment++) {
        if (interior.has(segment) || interior.has(segment + 1)) continue;
        const [lng, lat] = midpoint(line.points[segment], line.points[segment + 1]);
        if(showVertexPoints){
          if(!map.getBounds().pad(0.1).contains([lat,lng]))continue;
          const a=map.latLngToContainerPoint([line.points[segment][1],line.points[segment][0]]);
          const b=map.latLngToContainerPoint([line.points[segment+1][1],line.points[segment+1][0]]);
          if(a.distanceTo(b)<28)continue;
        }
        const handle = L.marker([lat, lng], {
          icon: midpointIcon, draggable: true, keyboard: false, bubblingMouseEvents: false, zIndexOffset: 400,
        }).addTo(midpointGroup);
        // Dragging a bend handle previews the new vertex, and dropping it adds the vertex.
        trackDrag(handle, {
          move: () => preview.current?.show(id,
            [...line.points.slice(0, segment + 1), toLngLat(handle.getLatLng()), ...line.points.slice(segment + 1)]),
          drop: () => {
            const here = handle.getLatLng();
            const point = snapGeometry(map, index, doc, visible, here, new Set([id])) ?? toLngLat(here);
            dispatch({ type: 'insert-vertex', lineId: id, after: segment, point });
          },
          reset: () => preview.current?.clear(),
        });
        handle.on('click', () => dispatch({ type: 'insert-vertex', lineId: id, after: segment, point: [lng, lat] }));
      }
    }

    return () => {
      vertexGroup.remove();
      midpointGroup.remove();
    };
  }, [map, doc, selection, tool, visible, preview, index, dispatch, active, showVertexPoints, viewVersion]);
}
