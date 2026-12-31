import { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import type { LngLat } from '../../../shared/types/geo';
import { Button, Notice } from '../../../shared/ui';
import { useEditor } from '../../editor';
import { useMap } from '../../map';
import { useSections } from '../state/SectionsProvider';
import './sections.css';

const WORLD: L.LatLngTuple[] = [[-89, -540], [-89, 540], [89, 540], [89, -540]];
const DRAFT_STYLE: L.PathOptions = { color: '#facc15', weight: 2, interactive: false };
const MESSAGE_MS = 8000;
const toLatLngs = (points: readonly LngLat[]) => points.map(([lng, lat]): L.LatLngTuple => [lat, lng]);

/** Above the lines (420 to 450) so that it can dim them. When everything outside is hidden, above handles (600) and labels (650) as well. */
const SHADE_Z = 455, HIDE_Z = 660, DRAW_Z = 670;

/** Leaflet lets clicks through an SVG layer whose shapes are not interactive. The padding keeps a dragged map covered. */
function createLayer(map: L.Map, name: string) {
  const pane = map.getPane(name) ?? map.createPane(name);
  return { pane, renderer: L.svg({ pane: name, padding: 1 }) };
}

/** The outlines of the sections, the shade outside the open one, and drawing new ones. Place it inside MapCanvas. */
export function SectionsLayer() {
  const map = useMap(), { sections, view, current, target } = useSections();

  useEffect(() => {
    if (!sections?.length || (!view.shown && !current)) return;
    const { pane, renderer } = createLayer(map, 'gd-sections'), hide = view.only && !!current;
    pane.style.zIndex = String(hide ? HIDE_Z : SHADE_Z);
    const group = L.layerGroup().addTo(map), options = { renderer, pane: 'gd-sections', interactive: false };
    if (current) L.polygon([WORLD, ...current.area.map(toLatLngs)], { ...options, stroke: false, fillOpacity: hide ? 1 : 0.45, className: hide ? 'section-shade-only' : 'section-shade' }).addTo(group);
    for (const { id, name, area, color } of view.shown ? sections : []) {
      const open = id === current?.id;
      if (hide && !open) continue;
      const shape = L.polygon(area.map(ring => [toLatLngs(ring)]), { ...options, color, weight: open ? 3 : 2, fill: !current, fillOpacity: 0.07 }).addTo(group);
      const label = document.createElement('span');
      label.textContent = name;
      // An open section is named on the Sections button. A label in the middle of it would only be in the way.
      if (!open) shape.bindTooltip(label, { permanent: true, direction: 'center', className: 'section-label' });
    }
    return () => { group.remove(); renderer.remove(); };
  }, [map, sections, view.shown, view.only, current]);

  useEffect(() => {
    if (target) map.fitBounds(L.latLngBounds(target.area.flatMap(toLatLngs)), { padding: [24, 24], maxZoom: 20 });
  }, [map, target]);

  return <><SectionDrawing /><RefusedEdit /></>;
}

const messageClass = 'geodraft-map-toolbar absolute left-1/2 top-12 z-[1000] w-max max-w-[min(34rem,90%)] -translate-x-1/2 shadow-lg';

function SectionDrawing() {
  const map = useMap(), { drawing, draw, finish, problem } = useSections(), [reason, setReason] = useState<string | null>(null);
  const latest = useRef(finish), confirm = useRef(() => {});
  useEffect(() => { latest.current = finish; }, [finish]);

  useEffect(() => {
    setReason(null);
    if (!drawing) return;
    const corners: LngLat[] = [], closed = drawing.kind === 'area', { pane, renderer } = createLayer(map, 'gd-section-draw'), options = { ...DRAFT_STYLE, renderer, pane: 'gd-section-draw' };
    pane.style.zIndex = String(DRAW_Z);
    let cursor: LngLat | null = null, busy = false;
    const path = (closed ? L.polygon([], { ...options, fillOpacity: 0.1 }) : L.polyline([], options)).addTo(map), dots = L.layerGroup().addTo(map), container = map.getContainer();
    const outline = drawing.kind === 'split' ? L.polygon(drawing.section.area.map(ring => [toLatLngs(ring)]), { ...options, fill: false, dashArray: '6 6' }).addTo(map) : null;
    // A line can only go through a section that is on screen.
    if (outline && !map.getBounds().contains(outline.getBounds())) map.fitBounds(outline.getBounds(), { padding: [48, 48] });
    container.style.cursor = 'crosshair';
    map.doubleClickZoom.disable();

    const redraw = () => {
      path.setLatLngs(toLatLngs(cursor ? [...corners, cursor] : corners));
      dots.clearLayers();
      for (const [lng, lat] of corners) L.circleMarker([lat, lng], { ...options, radius: 4, fillOpacity: 1 }).addTo(dots);
    };
    const end = confirm.current = async () => {
      if (busy) return;
      busy = true;
      // A double-click also fires two clicks at one spot.
      setReason(await latest.current(corners.filter((corner, i) => i === 0 || String(corner) !== String(corners[i - 1]))));
      busy = false;
    };
    const onClick = (event: L.LeafletMouseEvent) => { const { lng, lat } = event.latlng.wrap(); corners.push([lng, lat]); setReason(null); redraw(); };
    const onMove = (event: L.LeafletMouseEvent) => { cursor = [event.latlng.lng, event.latlng.lat]; redraw(); };
    const undo = () => { corners.pop(); setReason(null); redraw(); };
    const onUndo = (event: L.LeafletMouseEvent) => { L.DomEvent.preventDefault(event.originalEvent); undo(); };
    const onDouble = () => void end();
    const onKey = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA|BUTTON)$/.test(event.target.tagName) && event.key !== 'Escape') return;
      if (event.key === 'Enter') void end();
      else if (event.key === 'Escape') draw(null);
      else if (event.key === 'Backspace') undo();
    };
    map.on('click', onClick).on('mousemove', onMove).on('dblclick', onDouble).on('contextmenu', onUndo);
    window.addEventListener('keydown', onKey);
    return () => {
      map.off('click', onClick).off('mousemove', onMove).off('dblclick', onDouble).off('contextmenu', onUndo);
      window.removeEventListener('keydown', onKey);
      map.doubleClickZoom.enable();
      container.style.cursor = '';
      outline?.remove();
      path.remove();
      dots.remove();
      renderer.remove();
    };
  }, [map, drawing, draw]);

  if (!drawing) return null;
  const wrong = reason ?? problem;
  return <Notice tone={wrong ? 'warn' : 'info'} className={messageClass} action={<span className="flex gap-1.5">
    <Button size="xs" onClick={() => confirm.current()}>Finish</Button>
    <Button size="xs" variant="secondary" onClick={() => draw(null)}>Cancel</Button>
  </span>}>
    {wrong ?? `${drawing.kind === 'area' ? 'Click the corners of the new section.' : `Click a line across “${drawing.section.name}”.`} Double-click or Enter finishes, right-click or Backspace takes the last point back.`}
  </Notice>;
}

/** Says why an edit did not happen. */
function RefusedEdit() {
  const { state: { refused, editArea } } = useEditor(), { setView } = useSections();
  const [seen, setSeen] = useState(refused);
  useEffect(() => {
    if (refused === seen) return;
    const timer = setTimeout(() => setSeen(refused), MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [refused, seen]);
  if (refused === seen || !editArea) return null;
  return <Notice tone="warn" className={messageClass} action={<Button size="xs" variant="secondary" onClick={() => { setSeen(refused); setView({ only: false, locked: false }); }}>Allow edits everywhere</Button>}>
    That edit reaches outside “{editArea.name}”, so it was not made.
  </Notice>;
}
