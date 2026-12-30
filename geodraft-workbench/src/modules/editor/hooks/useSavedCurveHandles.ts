import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';
import { changeSavedCurve, curveControls, savedCurves, type CurveChange } from '../lib/saved-curves';
import { touchedLineIds } from '../lib/document-ops';
import { snapGeometry } from '../lib/snap-vertex';
import { MEASURED_LAYERS, projectOntoAxis, slideAxis, snapAlongAxis, type Planar, type SlideAxis } from '../lib/axial-move';
import { pixelBox, SNAP_RADIUS_PX } from '../lib/snap-vertex';
import { toLngLat } from '../lib/leaflet-helpers';
import { trackDrag } from '../map/drag-lifecycle';
import type { LineIndex } from '../lib/line-index';
import type { DragPreviewRef } from './useEditableLines';

const middleIcon = L.divIcon({ className: 'gd-local-control',
  html: '<span style="display:block;width:11px;height:11px;background:#22c55e;border:2px solid white;box-shadow:0 0 0 1px #166534"></span>',
  iconSize: [15, 15], iconAnchor: [7, 7] });
const endIcon = L.divIcon({ className: 'gd-vertex', iconSize: [12, 12] });

export function useSavedCurveHandles(preview: DragPreviewRef, index: LineIndex, visible: ReadonlySet<string>, active: boolean) {
  const map = useMap();
  const { state: { doc, selection, tool }, dispatch } = useEditor();
  useEffect(() => {
    if (!active || tool !== 'select') return;
    const group = L.layerGroup().addTo(map);
    for (const id of touchedLineIds(selection)) {
      const line = doc.lines[id];
      if (!line || !visible.has(line.layer)) continue;
      for (const curve of savedCurves(line)) {
        const controls = curveControls(curve);
        // A cul-de-sac is made of several curves that must stay tangent, so it has no side handles.
        const kinds = line.properties.source_line_ids ? ['start', 'via', 'end'] as const : ['start', 'left', 'via', 'right', 'end'] as const;
        for (const kind of kinds) {
          const end = kind === 'start' || kind === 'end';
          const point = kind === 'start' ? curve.points[0] : kind === 'end' ? curve.points.at(-1)!
            : controls[kind === 'left' ? 1 : kind === 'right' ? 3 : 2];
          const marker = L.marker([point[1], point[0]], {
            icon: end ? endIcon : middleIcon, draggable: true, keyboard: false, bubblingMouseEvents: false,
          }).bindTooltip(end ? 'Drag to snap this curve endpoint' : kind === 'via' ? 'Drag to adjust the curve bend' : 'Drag to shape this side of the curve').addTo(group);
          const excluded = new Set([id]);
          const zoom = map.getZoom();
          const planar: Planar = {
            toXY: p => { const q = map.project([p[1], p[0]], zoom); return [q.x, q.y]; },
            toLngLat: p => toLngLat(map.unproject(p, zoom)),
          };
          // A shared join follows the measured straight edge's axis, preserving its offset.
          const connected = !end ? undefined : doc.order.flatMap(otherId => {
            if (otherId === id) return [];
            const other = doc.lines[otherId];
            if (other.layer !== line.layer) return [];
            return [0, other.points.length - 1].filter(i => other.points[i][0] === point[0] && other.points[i][1] === point[1])
              .map(i => ({ id: otherId, index: i }));
          }).find(join => slideAxis(doc, { [join.id]: [join.index] }, join.id, join.index, planar));
          let axis: SlideAxis | null = connected ? slideAxis(doc, { [connected.id]: [connected.index] }, connected.id, connected.index, planar) : null;
          if (!axis && end && MEASURED_LAYERS.has(line.layer)) {
            const outside = kind === 'start' ? line.points[curve.start - 1] : line.points[curve.end + 1];
            if (outside) {
              const origin = planar.toXY(point), before = planar.toXY(outside);
              const dx = origin[0] - before[0], dy = origin[1] - before[1], length = Math.hypot(dx, dy);
              if (length > 1e-9) axis = { origin, unit: [dx / length, dy / length] };
            }
          }
          const change = (): CurveChange => {
            let target = toLngLat(marker.getLatLng());
            if (end) {
              if (axis) {
                const slid = projectOntoAxis(axis, planar.toXY(target));
                const at = planar.toLngLat(slid);
                const near = index.near(doc, pixelBox(map, L.latLng(at[1], at[0]), SNAP_RADIUS_PX * Math.SQRT2));
                target = planar.toLngLat(snapAlongAxis(near, visible, axis, slid, planar, SNAP_RADIUS_PX, excluded) ?? slid);
              } else target = snapGeometry(map, index, doc, visible, marker.getLatLng(), excluded) ?? target;
            }
            marker.setLatLng([target[1], target[0]]);
            if (kind === 'start' || kind === 'end') return { endpoint: kind, point: target };
            return kind === 'via' ? { via: target } : { control: kind === 'left' ? 1 : 3, point: target };
          };
          trackDrag(marker, {
            move: () => {
              const next = changeSavedCurve(doc, id, curve.slot, change());
              preview.current?.show(id, next.lines[id].points);
              for (const member of next.order) if (member !== id && next.lines[member] !== doc.lines[member])
                preview.current?.show(member, next.lines[member].points);
            },
            drop: () => dispatch({ type: 'edit-saved-curve', id, slot: curve.slot, change: change() }),
            reset: () => preview.current?.clear(),
          });
        }
      }
    }
    return () => { group.remove(); };
  }, [map, doc, selection, tool, active, visible, index, preview, dispatch]);
}
