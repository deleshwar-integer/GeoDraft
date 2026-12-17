import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import type { LineIndex } from '../lib/line-index';
import type { VertexSelection } from '../lib/types';
import { useEditor } from '../state/EditorProvider';
import { useLatest } from './useLatest';

const MARQUEE_STYLE: L.PathOptions = { color: '#facc15', weight: 1.5, dashArray: '4 4', fillOpacity: 0.08, interactive: false };
/** A drag shorter than this many pixels is a click, not a box. */
const MIN_BOX_PIXELS = 4;

/** Map gestures of the select tool: click empty ground to deselect, Shift+drag to box-select points. */
export function useMapGestures(index: LineIndex, visible: ReadonlySet<string>, active: boolean) {
  const map = useMap();
  const { state, dispatch } = useEditor();
  const latest = useLatest(state);
  const visibleRef = useLatest(visible);
  const { tool } = state;

  useEffect(() => {
    if (!active) return;
    // The editor owns right-click, so the browser menu stays out of the way.
    const onContext = (event: L.LeafletMouseEvent) => L.DomEvent.preventDefault(event.originalEvent);
    map.on('contextmenu', onContext);
    return () => { map.off('contextmenu', onContext); };
  }, [map, active]);

  useEffect(() => {
    if (!active || tool !== 'select') return;
    let origin: L.LatLng | null = null;
    let current: L.LatLng | null = null;
    let box: L.Rectangle | null = null;
    let additive = false;

    const onClick = (event: L.LeafletMouseEvent) => {
      if (!event.originalEvent.shiftKey) dispatch({ type: 'clear-selection' });
    };
    const onDown = (event: L.LeafletMouseEvent) => {
      if (!event.originalEvent.shiftKey || event.originalEvent.button !== 0) return;
      origin = current = event.latlng;
      additive = event.originalEvent.ctrlKey || event.originalEvent.metaKey;
      map.dragging.disable();
      box = L.rectangle(L.latLngBounds(origin, origin), MARQUEE_STYLE).addTo(map);
      document.addEventListener('mouseup', onUp, { once: true });
    };
    const onMove = (event: L.LeafletMouseEvent) => {
      if (!origin || !box) return;
      current = event.latlng;
      box.setBounds(L.latLngBounds(origin, current));
    };
    function onUp() {
      if (!origin || !current || !box) return;
      const moved = map.latLngToContainerPoint(origin).distanceTo(map.latLngToContainerPoint(current));
      const area = L.latLngBounds(origin, current);
      box.remove();
      box = null;
      origin = null;
      map.dragging.enable();
      if (moved < MIN_BOX_PIXELS) return;

      const vertices: VertexSelection = {};
      const { doc } = latest.current;
      const near = index.near(doc, { minX: area.getWest(), minY: area.getSouth(), maxX: area.getEast(), maxY: area.getNorth() });
      for (const id of near.order) {
        const line = doc.lines[id];
        if (!visibleRef.current.has(line.layer)) continue;
        const inside = line.points.flatMap(([lng, lat], index) => area.contains([lat, lng]) ? [index] : []);
        if (inside.length) vertices[id] = inside;
      }
      if (Object.keys(vertices).length || !additive) dispatch({ type: 'select-vertices', vertices, additive });
    }

    map.on('click', onClick).on('mousedown', onDown).on('mousemove', onMove);
    return () => {
      map.off('click', onClick).off('mousedown', onDown).off('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      box?.remove();
      map.dragging.enable();
    };
  }, [map, tool, active, dispatch, index, latest, visibleRef]);
}
