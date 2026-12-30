import { useEffect } from 'react';
import L from 'leaflet';
import type { LineIndex } from '../lib/line-index';
import { snapVertex } from '../lib/snap-vertex';
import { sketchPath } from '../lib/curves';
import { toLatLngs, toLngLat } from '../lib/leaflet-helpers';
import type { LngLat } from '../../../shared/types/geo';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';

const PATH_STYLE: L.PathOptions = { color: '#ff00d4', weight: 1.5, dashArray: '6 6', interactive: false };

/** Click to place points for a new road line, with a live preview that follows the cursor. */
export function useDrawTool(index: LineIndex, visible: ReadonlySet<string>, active: boolean) {
  const map = useMap();
  const { state, dispatch } = useEditor();
  const { tool, drawMode, draft, doc, radiusCurve } = state;

  useEffect(() => {
    if (!active || tool !== 'draw') return;
    const container = map.getContainer();
    container.style.cursor = 'crosshair';
    map.doubleClickZoom.disable();

    const onClick = (event: L.LeafletMouseEvent) => {
      const last = draft.at(-1);
      if (last && map.latLngToContainerPoint([last[1], last[0]]).distanceTo(event.containerPoint) <= 7) {
        dispatch({ type: 'stop-drawing' });
        return;
      }
      const point = snapVertex(map, index, doc, visible, event.latlng) ?? toLngLat(event.latlng);
      dispatch({ type: 'add-draft-point', point });
    };
    // A double-click also clicks twice at one spot. The repeat is dropped when the line is finished.
    const onFinish = () => { if (drawMode !== 'radius') dispatch({ type: 'finish-draft' }); };
    const onUndo = (event: L.LeafletMouseEvent) => {
      L.DomEvent.preventDefault(event.originalEvent);
      dispatch({ type: 'undo-draft-point' });
    };
    map.on('click', onClick).on('dblclick', onFinish).on('contextmenu', onUndo);
    return () => {
      map.off('click', onClick).off('dblclick', onFinish).off('contextmenu', onUndo);
      map.doubleClickZoom.enable();
      container.style.cursor = '';
    };
  }, [map, tool, active, dispatch, index, doc, visible, drawMode, draft]);

  useEffect(() => {
    if (!active || tool !== 'draw') return;
    const path = L.polyline([], PATH_STYLE).addTo(map);
    const dots = L.layerGroup().addTo(map);
    const snapMarker = L.circleMarker([0, 0], { color: '#22d3ee', weight: 2, radius: 6, fill: false, interactive: false });
    draft.forEach(([lng, lat]) => L.circleMarker([lat, lng], { ...PATH_STYLE, radius: 4, weight: 3, fillOpacity: 1, dashArray: undefined }).addTo(dots));
    path.setLatLngs(toLatLngs(sketchPath(draft, drawMode, radiusCurve)));

    const onMove = (event: L.LeafletMouseEvent) => {
      const snap = snapVertex(map, index, doc, visible, event.latlng);
      if (snap) snapMarker.setLatLng([snap[1], snap[0]]).addTo(map);
      else snapMarker.remove();
      if (drawMode === 'radius' && draft.length === 2) return;
      const ahead: LngLat[] = [...draft, snap ?? toLngLat(event.latlng)];
      path.setLatLngs(toLatLngs(sketchPath(ahead, drawMode, radiusCurve)));
    };
    map.on('mousemove', onMove);
    return () => {
      map.off('mousemove', onMove);
      path.remove();
      dots.remove();
      snapMarker.remove();
    };
  }, [map, tool, active, drawMode, draft, index, doc, visible, radiusCurve]);
}
