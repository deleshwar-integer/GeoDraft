import { useEffect, useMemo, useState } from 'react';
import L from 'leaflet';
import { Button } from '../../../../shared/ui';
import { localFrame, type Point2 } from '../../../../shared/lib/geo-math';
import type { LngLat } from '../../../../shared/types/geo';
import { measureAngle, perpendicularEnd, pickMeasurementLine } from '../../lib/road-measurement';
import { useMap } from '../../state/MapContext';

const METRES_PER_FOOT = 0.3048;
const RIGHT_ANGLE_TOLERANCE = 1;
const LINE_HIT_RADIUS_PX = 8;
const formatDistance = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const toMap = ([lon, lat]: LngLat): L.LatLngTuple => [lat, lon];
const fromMap = ({ lng, lat }: L.LatLng): LngLat => [lng, lat];
const isControl = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest('.leaflet-control'));

interface DistanceRulerProps {
  onClose(): void;
  roadPaths: readonly LngLat[][];
  embedded?: boolean;
  onMeasurementStart?(point: LngLat | null): void;
}

export function DistanceRuler({ onClose, roadPaths, embedded = false, onMeasurementStart }: DistanceRulerProps) {
  const map = useMap();
  const [points, setPoints] = useState<LngLat[]>([]);
  const [clickedDirection, setClickedDirection] = useState<Point2 | null>(null);
  const [reference, setReference] = useState<LngLat[]>([]);
  const [choosingReference, setChoosingReference] = useState(false);
  const [cursor, setCursor] = useState<{ point: LngLat; shift: boolean } | null>(null);
  const [finished, setFinished] = useState(false);
  const start = points[0];
  useEffect(() => { onMeasurementStart?.(start ?? null); }, [start, onMeasurementStart]);
  const direction = useMemo((): Point2 | null => {
    if (reference.length === 2) {
      const [x, y] = localFrame(reference[0]).toLocal(reference[1]);
      const length = Math.hypot(x, y);
      return length >= 0.01 ? [x / length, y / length] : null;
    }
    return clickedDirection;
  }, [reference, clickedDirection]);

  const preview = start && cursor && !choosingReference
    ? cursor.shift && direction ? perpendicularEnd(start, cursor.point, direction) : cursor.point
    : null;
  const end = points[1] ?? preview;
  const angle = start && end && direction ? measureAngle(start, end, direction) : null;
  const perpendicular = angle !== null && angle >= 90 - RIGHT_ANGLE_TOLERANCE;
  const distance = start && end ? map.distance(toMap(start), toMap(end)) : 0;
  const width = start && end && direction
    ? map.distance(toMap(start), toMap(perpendicularEnd(start, end, direction))) : null;

  useEffect(() => {
    const layer = L.layerGroup().addTo(map);
    const color = perpendicular ? '#22c55e' : '#2563eb';
    const polyline = (positions: LngLat[], stroke: string, dashed = false) => {
      L.polyline(positions.map(toMap), {
        color: stroke, weight: 1.5, dashArray: dashed ? '5 4' : undefined, interactive: false,
      }).addTo(layer);
    };

    if (reference.length === 2) polyline(reference, '#06b6d4', true);
    else if (choosingReference && reference[0] && cursor) polyline([reference[0], cursor.point], '#06b6d4', true);
    else if (start && direction) {
      const frame = localFrame(start);
      const [ux, uy] = direction;
      polyline([frame.toLngLat(-ux * 8, -uy * 8), frame.toLngLat(ux * 8, uy * 8)], '#06b6d4', true);
    }
    if (start && end) polyline([start, end], color, points.length < 2);
    for (const point of [...points, ...(choosingReference ? reference : [])]) {
      L.circleMarker(toMap(point), {
        radius: 5, color: '#fff', fillColor: color, fillOpacity: 1, interactive: false,
      }).addTo(layer);
    }
    return () => { layer.remove(); };
  }, [map, points, start, end, perpendicular, direction, reference, choosingReference, cursor]);

  useEffect(() => {
    if (finished) return;
    const container = map.getContainer();
    const previousCursor = container.style.cursor;
    container.style.cursor = 'crosshair';
    let dragged = false;

    function startPointer() { dragged = false; }
    function markDrag() { dragged = true; setCursor(null); }
    function leave() { setCursor(null); }
    function move(event: PointerEvent) {
      if (isControl(event.target) || (dragged && event.buttons !== 0) || (!choosingReference && points.length !== 1)) return;
      setCursor({ point: fromMap(map.mouseEventToLatLng(event)), shift: event.shiftKey });
    }
    function shiftChanged(event: KeyboardEvent) {
      if (event.key === 'Shift') setCursor(previous => previous && { ...previous, shift: event.shiftKey });
    }
    function addPoint(event: MouseEvent) {
      if (isControl(event.target)) return;
      event.stopPropagation();
      if (dragged) return;
      const point = fromMap(map.mouseEventToLatLng(event));
      if (choosingReference) {
        if (!reference.length) setReference([point]);
        else if (map.distance(toMap(reference[0]), toMap(point)) >= 0.01) {
          setReference([reference[0], point]);
          setChoosingReference(false);
        }
      } else if (points.length < 2) {
        if (!start) {
          const click = map.mouseEventToContainerPoint(event);
          const nearby = map.containerPointToLatLng(click.add([LINE_HIT_RADIUS_PX, 0]));
          const hit = pickMeasurementLine(point, roadPaths, map.distance(toMap(point), nearby));
          setClickedDirection(hit?.direction ?? null);
          setPoints([hit?.point ?? point]);
          setCursor(null);
          return;
        }
        const target = event.shiftKey && direction ? perpendicularEnd(start, point, direction) : point;
        if (map.distance(toMap(start), toMap(target)) >= 0.01) setPoints([...points, target]);
      }
      setCursor(null);
    }
    function preventDoubleClick(event: MouseEvent) {
      if (!isControl(event.target)) event.stopPropagation();
    }

    map.on('dragstart', markDrag);
    container.addEventListener('pointerdown', startPointer, true);
    container.addEventListener('pointermove', move, true);
    container.addEventListener('pointerleave', leave);
    container.addEventListener('click', addPoint, true);
    container.addEventListener('dblclick', preventDoubleClick, true);
    window.addEventListener('keydown', shiftChanged);
    window.addEventListener('keyup', shiftChanged);
    return () => {
      container.style.cursor = previousCursor;
      map.off('dragstart', markDrag);
      container.removeEventListener('pointerdown', startPointer, true);
      container.removeEventListener('pointermove', move, true);
      container.removeEventListener('pointerleave', leave);
      container.removeEventListener('click', addPoint, true);
      container.removeEventListener('dblclick', preventDoubleClick, true);
      window.removeEventListener('keydown', shiftChanged);
      window.removeEventListener('keyup', shiftChanged);
    };
  }, [map, finished, points, start, direction, reference, choosingReference, roadPaths]);

  const readDistance = (value: number) => `${formatDistance.format(value)} m / ${formatDistance.format(value / METRES_PER_FOOT)} ft`;
  return <div role="group" aria-label="Distance ruler"
    className={embedded ? "geodraft-map-toolbar grid gap-2 border-b border-edge bg-panel p-2"
      : "geodraft-map-toolbar absolute right-3 top-16 z-[1000] grid max-w-[calc(100%-64px)] gap-2 rounded-xl border border-edge bg-panel p-2 shadow-lg"}>
    <p role="status" className="px-1 text-xs font-semibold">
      {choosingReference ? (reference.length ? 'Click the second point along the road' : 'Click the first point along the road')
        : end ? readDistance(distance) : start ? 'Move the cursor, then place the second point' : 'Click the first measurement point'}
    </p>
    {angle !== null && <div className={`grid gap-0.5 px-1 text-xs ${perpendicular ? 'font-semibold text-green-600 dark:text-green-400' : 'text-muted'}`}>
      <span>{angle.toFixed(1)}° to reference line{perpendicular ? ' · Perpendicular' : ''}</span>
      {width !== null && <span>Across-road distance {readDistance(width)}</span>}
    </div>}
    {!finished && !choosingReference && <p className="px-1 text-xs text-muted">
      {direction ? 'Hold Shift to snap to 90°.' : (start ? 'Free measurement' : 'Start on a visible line to measure its perpendicular.')}
    </p>}
    <div className="flex flex-wrap gap-1">
      {finished
        ? <Button variant="secondary" size="sm" onClick={() => { setPoints([]); setClickedDirection(null); setFinished(false); }}>Measure again</Button>
        : <>
          <Button variant="secondary" size="sm" disabled={!points.length || choosingReference}
            onClick={() => { setPoints(points.slice(0, -1)); if (points.length === 1) setClickedDirection(null); setCursor(null); }}>Undo</Button>
          <Button variant="secondary" size="sm" disabled={points.length < 2 || choosingReference}
            onClick={() => setFinished(true)}>Finish</Button>
          <Button variant="secondary" size="sm" onClick={() => {
            setReference([]);
            setCursor(null);
            setChoosingReference(!choosingReference);
          }}>{choosingReference ? 'Use auto direction' : 'Set road direction'}</Button>
        </>}
      <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
    </div>
  </div>;
}
