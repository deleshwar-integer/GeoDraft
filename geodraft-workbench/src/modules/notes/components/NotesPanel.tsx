import { useEffect, useRef, useState } from 'react';
import { Check, MapPin, Pencil, Plus, RotateCcw, Trash2, type LucideIcon } from 'lucide-react';
import type { Note } from '../../../../shared/notes/note-api';
import { Button, CheckboxField, Notice, Spinner, Tooltip } from '../../../shared/ui';
import { useSections } from '../../sections';
import { useNotes } from '../state/NotesProvider';
import { NoteRow } from './NoteRow';

export function IconButton({ icon: Icon, label, about, onClick }: { icon: LucideIcon; label: string; about: string; onClick(): void }) {
  return <Tooltip content={label} side="top" size="sm">
    <Button size="xs" variant="ghost" className="px-1" aria-label={`${label}: ${about}`} onClick={onClick}><Icon size={12} aria-hidden="true" /></Button>
  </Tooltip>;
}

const shortText = (text: string) => text.length > 40 ? `${text.slice(0, 40)}…` : text;

/** The notes on the map's Notes card. `onLeave` closes the card, for what goes on elsewhere. */
export function NotesPanel({ onLeave }: { onLeave(): void }) {
  const { projectId, notes, problem, mayAdd, mayChange, change, write, selected, select, goTo, pins, showPins } = useNotes(), { sections, current } = useSections();
  const [settled, showSettled] = useState(false), [onlySection, setOnlySection] = useState(false), [removing, setRemoving] = useState<string | null>(null), list = useRef<HTMLUListElement>(null);
  const shown = notes?.filter(note => (settled || !note.resolved || note.id === selected) && (!onlySection || !current || note.section === current.id)) ?? [];
  const open = notes?.filter(note => !note.resolved).length ?? 0;
  useEffect(() => { if (selected) list.current?.querySelector(`[data-note="${selected}"]`)?.scrollIntoView({ block: 'nearest' }); }, [selected]);

  const about = (note: Note) => !note.drawing ? 'Whole project' : note.section ? sections?.find(section => section.id === note.section)?.name ?? 'Deleted section' : null;
  return <>
    <div className="flex items-center gap-2">
      <h2 className="text-xs font-semibold text-surface-900">Notes</h2>
      {notes && <span className="text-2xs text-surface-500">{open} open</span>}
      {mayAdd && <Button size="xs" className="ml-auto" onClick={() => { onLeave(); write(); }}><Plus size={12} aria-hidden="true" /> New note</Button>}
    </div>
    {problem && <Notice tone="error">{problem}</Notice>}
    {!notes && !problem && <Spinner label="Loading the notes" />}
    {notes && !shown.length && <p className="text-2xs text-surface-500">{notes.length ? 'No open notes here.' : 'None yet. A note can be about the drawing, a section or a place on the map, with screenshots.'}</p>}
    {shown.length > 0 && <ul ref={list} className="grid max-h-[45vh] gap-1 overflow-y-auto">{shown.map(note => {
      const text = shortText(note.text);
      return <NoteRow key={note.id} projectId={projectId} note={note} about={about(note)} selected={note.id === selected}>
        {removing === note.id ? <>
          <Button size="xs" variant="destructive" onClick={() => { setRemoving(null); void change(note, { removed: true }); }}>Delete</Button>
          <Button size="xs" variant="ghost" onClick={() => setRemoving(null)}>Keep</Button>
        </> : <>
          {note.point && <IconButton icon={MapPin} label="Show on the map" about={text} onClick={() => goTo(note)} />}
          {mayAdd && <IconButton icon={note.resolved ? RotateCcw : Check} label={note.resolved ? 'Open again' : 'Resolve'} about={text} onClick={() => { if (note.id === selected) select(null); void change(note, { resolved: !note.resolved }); }} />}
          {mayChange(note) && <>
            {/* A note on the whole project is changed on the Projects page. */}
            {note.drawing && <IconButton icon={Pencil} label="Change" about={text} onClick={() => { onLeave(); write(note); }} />}
            <IconButton icon={Trash2} label="Delete" about={text} onClick={() => setRemoving(note.id)} />
          </>}
        </>}
      </NoteRow>;
    })}</ul>}
    {!!notes?.length && <div className="grid gap-1 border-t border-edge pt-1.5 text-2xs">
      <CheckboxField checked={pins} onCheckedChange={showPins}>Pins on the map</CheckboxField>
      <CheckboxField checked={settled} onCheckedChange={showSettled}>Show resolved notes</CheckboxField>
      {current && <CheckboxField checked={onlySection} onCheckedChange={setOnlySection}>Only notes on “{current.name}”</CheckboxField>}
    </div>}
  </>;
}
