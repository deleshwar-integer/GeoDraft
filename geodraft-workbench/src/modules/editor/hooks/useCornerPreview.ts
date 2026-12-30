import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';
import { closestCutPoint } from '../lib/closest-line-point';
import { fitCorner } from '../lib/corner-fit';
import { LineIndex } from '../lib/line-index';
import { pixelBox, SNAP_RADIUS_PX } from '../lib/snap-vertex';
import { toLatLngs } from '../lib/leaflet-helpers';

/** Try the second edge under the cursor without committing a pick or changing the document. */
export function useCornerPreview(visible: ReadonlySet<string>, active: boolean) {
  const map = useMap();
  const { state: { doc, tool, cornerPicks, cornerRadiusFt } } = useEditor();
  useEffect(() => {
    if (!active || tool !== 'corner' || cornerPicks.length !== 1) return;
    const first = cornerPicks[0];
    const layer = doc.lines[first.lineId]?.layer;
    if (!layer || !visible.has(layer)) return;
    const index = new LineIndex();
    index.follow(doc);
    const group = L.layerGroup().addTo(map);
    const path = L.polyline([], { color: '#ff00d4', weight: 1.5, interactive: false }).addTo(group);
    const candidate = L.circleMarker([0, 0], {
      radius: 5, color: '#111827', fillColor: '#ff00d4', fillOpacity: 1, interactive: false,
    });
    let frame = 0;
    let cursor: L.LatLng | undefined;
    const clear = () => {
      cancelAnimationFrame(frame); frame = 0; cursor = undefined;
      path.setLatLngs([]); candidate.remove();
    };
    const render = () => {
      frame = 0;
      if (!cursor) return;
      const screen = map.latLngToContainerPoint(cursor);
      const near = index.near(doc, pixelBox(map, cursor, SNAP_RADIUS_PX));
      let best = SNAP_RADIUS_PX;
      let pick: typeof first | undefined;
      for (const id of near.order) {
        const line = doc.lines[id];
        if (line.layer !== layer || !visible.has(line.layer)) continue;
        const hit = closestCutPoint(map, line.points, map.project(cursor));
        if (!hit || (id === first.lineId && hit.position.segment === first.segment)) continue;
        const distance = screen.distanceTo(map.latLngToContainerPoint([hit.point[1], hit.point[0]]));
        if (distance >= best) continue;
        best = distance;
        pick = { lineId: id, segment: hit.position.segment, point: hit.point };
      }
      const fit = pick ? fitCorner(doc, [first, pick], cornerRadiusFt) : null;
      path.setLatLngs(toLatLngs(fit?.arc ?? []));
      if (pick && fit?.arc.length) candidate.setLatLng([pick.point[1], pick.point[0]]).addTo(group);
      else candidate.remove();
    };
    const move = (event: L.LeafletMouseEvent) => {
      cursor = event.latlng;
      frame ||= requestAnimationFrame(render);
    };
    const host = map.getContainer();
    map.on('mousemove', move);
    map.on('movestart', clear);
    host.addEventListener('mouseleave', clear);
    return () => {
      clear(); group.remove();
      map.off('mousemove', move);
      map.off('movestart', clear);
      host.removeEventListener('mouseleave', clear);
    };
  }, [map, active, tool, doc, cornerPicks, cornerRadiusFt, visible]);
}
