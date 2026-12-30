import { useEffect, useMemo } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { ALIGNMENT_WARNING_COLOR, bocEdges, centerMisaligned, isRoadCenter } from '../lib/boc-alignment';
import { toLngLat, toLatLngs } from '../lib/leaflet-helpers';
import { prepareRoadShift } from '../lib/road-section-shift';
import { trackDrag } from '../map/drag-lifecycle';
import { useEditor } from '../state/EditorProvider';

export function useRoadShift(active: boolean) {
  const map = useMap();
  const { state: { doc, roadShift, tool }, dispatch } = useEditor();
  const section = useMemo(() => tool === 'road-shift' && roadShift
    ? prepareRoadShift(doc, roadShift.id, roadShift.point) : null, [doc, roadShift, tool]);

  useEffect(() => {
    if (!active || !section) return;
    const group = L.layerGroup().addTo(map);
    const toMap = ([x, y]: [number, number]): L.LatLngTuple => [y, x];
    const split = new Map(section.pieces.map(piece => [piece.line.id, piece.parts]));
    const traces = section.pieces.flatMap(({ line, parts }) => {
      const centers = isRoadCenter(line);
      const edges = centers ? bocEdges(doc, line).flatMap(edge => split.get(edge.id) ?? [{ points: edge.points, moving: false }]) : [];
      return parts.filter(part => part.moving).map(({ points }) => ({
        points, center: centers, edges, path: L.polyline(toLatLngs(points), {
          color: centers && centerMisaligned(points, edges.map(edge => edge.points)) ? ALIGNMENT_WARNING_COLOR : '#ff00d4',
          weight: 1.5, interactive: false,
        }).addTo(group),
      }));
    });
    for (const point of section.bounds) L.circleMarker(toMap(point), {
      radius: 5, color: '#fff', fillColor: '#06b6d4', fillOpacity: 1, interactive: false,
    }).addTo(group);

    const handle = L.marker(toMap(section.midpoint), {
      draggable: true, bubblingMouseEvents: false, title: 'Drag to shift the whole road section',
      icon: L.divIcon({ className: 'gd-road-shift-handle', html: '<span aria-hidden="true">↔</span>', iconSize: [28, 28] }),
    });
    const frame = section.frame;
    let origin = frame.toLocal(section.midpoint);
    let dragging = false;

    function positionHandle() {
      if (dragging) return;
      const size = map.getSize();
      const pad = Math.min(30, size.x / 4, size.y / 4);
      const viewport = L.bounds([pad, pad], [size.x - pad, size.y - pad]);
      const midpoint = map.latLngToContainerPoint(toMap(section!.midpoint));
      let best: L.Point | undefined = viewport.contains(midpoint) ? midpoint : undefined;
      let distance = best ? 0 : Infinity;
      for (const { points, center } of traces) {
        if (!center || distance === 0) continue;
        for (let i = 1; i < points.length; i++) {
          const a = map.latLngToContainerPoint(toMap(points[i - 1]));
          const b = map.latLngToContainerPoint(toMap(points[i]));
          const clipped = L.LineUtil.clipSegment(a, b, viewport);
          if (!clipped) continue;
          const target = L.LineUtil.closestPointOnSegment(size.divideBy(2), ...clipped);
          const gap = target.distanceTo(size.divideBy(2));
          if (gap < distance) { best = target; distance = gap; }
        }
      }
      if (!best) group.removeLayer(handle);
      else {
        handle.setLatLng(map.containerPointToLatLng(best));
        if (!group.hasLayer(handle)) handle.addTo(group);
      }
    }

    function displacement() {
      const [x, y] = frame.toLocal(toLngLat(handle.getLatLng()));
      return [x - origin[0], y - origin[1]] as const;
    }

    map.on('moveend zoomend resize', positionHandle);
    positionHandle();
    /** Draw the moving parts of the section this far from where they started, in metres. */
    function show(dx: number, dy: number) {
      const move = (point: [number, number]) => {
        const [x, y] = frame.toLocal(point);
        return frame.toLngLat(x + dx, y + dy);
      };
      for (const { points, path, center, edges } of traces) {
        const shifted = points.map(move);
        path.setLatLngs(toLatLngs(shifted));
        if (center) path.setStyle({ color: centerMisaligned(shifted, edges.map(edge =>
          edge.moving ? edge.points.map(move) : edge.points)) ? ALIGNMENT_WARNING_COLOR : '#ff00d4' });
      }
    }

    trackDrag(handle, {
      start: () => {
        dragging = true;
        origin = frame.toLocal(toLngLat(handle.getLatLng()));
      },
      move: () => show(...displacement()),
      drop: () => {
        const [dx, dy] = displacement();
        const [x, y] = frame.toLocal(section.midpoint);
        dispatch({ type: 'apply-road-shift', target: frame.toLngLat(x + dx, y + dy) });
      },
      reset: () => {
        dragging = false;
        show(0, 0);
      },
    });
    return () => {
      map.off('moveend zoomend resize', positionHandle);
      group.remove();
    };
  }, [map, active, doc, section, dispatch]);
}
