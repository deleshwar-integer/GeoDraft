import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { toLatLngs, toLngLat } from '../lib/leaflet-helpers';
import type { LineIndex } from '../lib/line-index';
import { intersectionCopies, replicateLine } from '../lib/replicate-line';
import { snapVertex } from '../lib/snap-vertex';
import { useEditor } from '../state/EditorProvider';

export function useReplicaTool(index: LineIndex, visible: ReadonlySet<string>, active: boolean) {
  const map = useMap();
  const { state, dispatch } = useEditor();
  const { doc, replica, tool } = state;

  useEffect(() => {
    if (!active || tool !== 'replica' || !replica) return;
    const line = doc.lines[replica.id];
    if (!line) return;
    const container = map.getContainer();
    const previousCursor = container.style.cursor;
    container.style.cursor = 'crosshair';
    const preview = L.polyline([], { color: '#ff00d4', weight: 1.5, dashArray: '5 4', interactive: false }).addTo(map);
    const guide = L.polyline([], { color: '#22d3ee', weight: 1.5, dashArray: '5 4', interactive: false }).addTo(map);
    const marker = L.circleMarker([0, 0], { radius: 5, color: '#22d3ee', interactive: false });
    if (replica.anchor) marker.setLatLng([replica.anchor[1], replica.anchor[0]]).addTo(map);

    const intersection = L.layerGroup().addTo(map);
    if (replica.mode === 'intersection' && replica.anchor) {
      for (const axis of replica.axes) L.polyline(toLatLngs([replica.anchor, axis]), {
        color: '#22d3ee', weight: 1.5, dashArray: '5 4', interactive: false,
      }).addTo(intersection);
      intersectionCopies(line, replica.anchor, replica.axes).forEach((copy, index) => {
        if (!replica.skipped.includes(index)) L.polyline(toLatLngs(copy.points), {
          color: '#ff00d4', weight: 1.5, dashArray: '5 4', interactive: false,
        }).addTo(intersection);
      });
    }

    function point(event: L.LeafletMouseEvent) {
      return snapVertex(map, index, doc, visible, event.latlng) ?? toLngLat(event.latlng);
    }
    function onClick(event: L.LeafletMouseEvent) {
      dispatch({ type: 'replica-point', point: point(event) });
    }
    function onMove(event: L.LeafletMouseEvent) {
      const target = point(event);
      const anchor = replica?.anchor ?? target;
      if (replica?.mode === 'intersection') {
        if (replica.anchor && replica.axes.length < 2) guide.setLatLngs(toLatLngs([anchor, target]));
        return;
      }
      if (replica?.mode === 'mirror') guide.setLatLngs(toLatLngs([anchor, target]));
      const result = line && replica && (replica.anchor || replica.mode === 'rotate')
        ? replicateLine(line, replica.mode, anchor, target) : null;
      preview.setLatLngs(toLatLngs(result?.points ?? []));
    }
    map.on('click', onClick).on('mousemove', onMove);
    return () => {
      map.off('click', onClick).off('mousemove', onMove);
      container.style.cursor = previousCursor;
      preview.remove();
      guide.remove();
      marker.remove();
      intersection.remove();
    };
  }, [map, active, tool, replica, index, doc, visible, dispatch]);
}
