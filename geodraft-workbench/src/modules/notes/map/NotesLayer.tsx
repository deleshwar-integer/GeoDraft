import { useEffect } from 'react';
import L from 'leaflet';
import { Button, Notice } from '../../../shared/ui';
import { useMap } from '../../map';
import { useNotes } from '../state/NotesProvider';
import './notes.css';

/** Above the drag handles (600), and under what hides everything outside a section (660). */
const PANE_Z = 645;
const PIN = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" aria-hidden="true"><path d="M5 7h14M5 12h14M5 17h8"/></svg>';

/** The pins of the notes, and placing a new one. Place it inside MapCanvas. */
export function NotesLayer() {
  const map = useMap(), { notes, pins, draft, selected, select, showPanel, target, setDraft, busy, place, mapElement } = useNotes();

  useEffect(() => {
    mapElement.current = map.getContainer();
    return () => { mapElement.current = null; };
  }, [map, mapElement]);

  useEffect(() => {
    const pane = map.getPane('gd-notes') ?? map.createPane('gd-notes');
    pane.style.zIndex = String(PANE_Z);
    const group = L.layerGroup().addTo(map);
    const icon = (state: string) => L.divIcon({ className: `note-pin ${state}`, html: PIN, iconSize: [22, 22], iconAnchor: [0, 22] });
    for (const note of pins ? notes ?? [] : []) {
      // The one that is being changed is drawn where it goes.
      if (!note.point || note.id === draft?.note?.id || (note.resolved && note.id !== selected)) continue;
      const state = `${note.resolved ? 'note-pin-resolved' : ''} ${note.id === selected ? 'note-pin-selected' : ''}`;
      const label = document.createElement('span');
      label.textContent = note.text.length > 80 ? `${note.text.slice(0, 80)}…` : note.text;
      L.marker([note.point[1], note.point[0]], { pane: 'gd-notes', icon: icon(state), alt: `Note: ${label.textContent}`, bubblingMouseEvents: false })
        .bindTooltip(label, { direction: 'top', offset: [11, -22] })
        .on('click', () => { select(note); showPanel(); }).addTo(group);
    }
    if (draft?.point) L.marker([draft.point[1], draft.point[0]], { pane: 'gd-notes', icon: icon('note-pin-selected'), interactive: false }).addTo(group);
    return () => { group.remove(); };
  }, [map, notes, pins, draft?.point, draft?.note, selected, select, showPanel]);

  useEffect(() => {
    if (target) map.setView([target.point[1], target.point[0]], Math.max(map.getZoom(), 18));
  }, [map, target]);

  useEffect(() => {
    if (busy !== 'placing') return;
    const container = map.getContainer();
    const onClick = (event: L.LeafletMouseEvent) => {
      const { lng, lat } = event.latlng.wrap();
      setDraft({ point: [lng, lat] });
      place(false);
    };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') place(false); };
    container.style.cursor = 'crosshair';
    map.on('click', onClick);
    window.addEventListener('keydown', onKey);
    return () => {
      container.style.cursor = '';
      map.off('click', onClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [map, busy, setDraft, place]);

  if (busy !== 'placing') return null;
  return <Notice className="geodraft-map-toolbar absolute left-1/2 top-12 z-[1000] w-max max-w-[min(34rem,90%)] -translate-x-1/2 shadow-lg"
    action={<Button size="xs" variant="secondary" onClick={() => place(false)}>Cancel</Button>}>Click the place of the note on the map.</Notice>;
}
