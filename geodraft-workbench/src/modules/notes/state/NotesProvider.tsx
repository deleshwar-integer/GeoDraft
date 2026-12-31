import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import type { Note, NoteChanges } from '../../../../shared/notes/note-api';
import { includesAccess } from '../../../../shared/projects/project-api';
import type { LngLat } from '../../../shared/types/geo';
import { useAuth } from '../../auth';
import { useDrawing, useProjects } from '../../projects';
import { useRun } from '../../run';
import { useSections } from '../../sections';
import { captureElement } from '../lib/capture';
import { addFile, addNote, changeNote, getNotes } from '../api/notes-api';

/** A note that is being written. */
export interface NoteDraft {
  /** The note that is changed, or null for a new one. */
  note: Note | null;
  text: string;
  section: string | null;
  point: LngLat | null;
  /** Not sent yet. */
  files: File[];
  /** Why the last step did not work. */
  problem: string | null;
}

interface NotesContextValue {
  /** False without a database, or while no drawing is open. */
  available: boolean;
  projectId: string;
  /** Those of the open drawing and of the project as a whole. Null until they are loaded. */
  notes: Note[] | null;
  problem: string | null;
  mayAdd: boolean;
  /** Whether this person may change the text, and delete the note. */
  mayChange(note: Note): boolean;
  /** Returns whether it worked. `problem` says why not. */
  change(note: Note, changes: NoteChanges): Promise<boolean>;
  draft: NoteDraft | null;
  /** Write a new note, or change the given one. */
  write(note?: Note): void;
  setDraft(change: Partial<NoteDraft> | null): void;
  /** Save the draft. When that does not work, it stays and says why. */
  save(): Promise<void>;
  /** What the form waits for on the map. */
  busy: 'placing' | 'capturing' | null;
  place(placing: boolean): void;
  /** Add a screenshot of the map to the draft. Call it from a click, or the browser refuses. */
  capture(): Promise<void>;
  /** Set by the map. */
  mapElement: RefObject<HTMLElement | null>;
  /** The note that was clicked, in the list or on the map. */
  selected: string | null;
  select(note: Note | null): void;
  /** Where the map should go. A new object for each request. */
  target: { point: LngLat } | null;
  goTo(note: Note): void;
  pins: boolean;
  showPins(shown: boolean): void;
  /** Grows with every request to show the panel. */
  panelRequests: number;
  showPanel(): void;
}

const NotesContext = createContext<NotesContextValue | null>(null);
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function NotesProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth(), { available: hasDatabase } = useProjects(), { drawingId } = useRun(), { current: section } = useSections();
  const project = useDrawing(drawingId)?.project, projectId = project?.id ?? '', available = hasDatabase && !!projectId;
  const [loaded, setLoaded] = useState<{ projectId: string; notes: Note[] } | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [draft, changeDraft] = useState<NoteDraft | null>(null), [busy, setBusy] = useState<NotesContextValue['busy']>(null);
  const [selected, setSelected] = useState<string | null>(null), [target, setTarget] = useState<NotesContextValue['target']>(null);
  const [pins, showPins] = useState(true), [panelRequests, setPanelRequests] = useState(0);

  const reload = useCallback(async () => {
    if (!available) return;
    try {
      setLoaded({ projectId, notes: await getNotes(projectId) });
      setProblem(null);
    } catch (error) { setProblem(messageOf(error)); }
  }, [available, projectId]);
  useEffect(() => {
    void reload();
    const load = () => void reload();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [reload]);
  useEffect(() => {
    changeDraft(null);
    setBusy(null);
    setSelected(null);
    setTarget(null);
    setProblem(null);
  }, [drawingId]);

  const notes = useMemo(() => loaded?.projectId === projectId ? loaded.notes.filter(note => !note.drawing || note.drawing === drawingId) : null, [loaded, projectId, drawingId]);
  const mayAdd = available && !!project && !project.archived && includesAccess(project.access, 'reviewer');
  const isOwner = project?.access === 'owner';
  const mayChange = useCallback((note: Note) => mayAdd && (isOwner || note.author?.id === user.id), [mayAdd, isOwner, user.id]);

  const change = useCallback(async (note: Note, changes: NoteChanges) => {
    try {
      await changeNote(projectId, note.id, changes);
    } catch (error) {
      await reload();
      setProblem(messageOf(error));
      return false;
    }
    await reload();
    return true;
  }, [projectId, reload]);

  const write = useCallback((note?: Note) => changeDraft(note ? { note, text: note.text, section: note.section, point: note.point, files: [], problem: null }
    : { note: null, text: '', section: section?.id ?? null, point: null, files: [], problem: null }), [section]);
  const setDraft = useCallback((next: Partial<NoteDraft> | null) => changeDraft(before => next && before ? { ...before, ...next } : null), []);

  const save = useCallback(async () => {
    if (!draft) return;
    const text = draft.text.trim();
    let id = draft.note?.id, files = draft.files;
    try {
      if (draft.note) {
        const { note, section, point } = draft;
        const changes: NoteChanges = { ...(text !== note.text && { text }), ...(section !== note.section && { section }), ...(String(point) !== String(note.point) && { point }) };
        if (Object.keys(changes).length) await changeNote(projectId, note.id, changes);
      } else id = (await addNote(projectId, { text, drawing: drawingId, section: draft.section, point: draft.point })).id;
      for (const file of draft.files) {
        await addFile(projectId, file, id);
        files = files.filter(item => item !== file);
      }
    } catch (error) {
      // When the note itself is there, trying again must not make a second one, and sends only the files that are left.
      const saved = id ? (await getNotes(projectId).catch(() => [])).find(note => note.id === id) : undefined;
      changeDraft({ ...draft, ...(saved && { note: saved, files }), problem: messageOf(error) });
      await reload();
      return;
    }
    changeDraft(null);
    setSelected(id ?? null);
    await reload();
  }, [draft, projectId, drawingId, reload]);

  const mapElement = useRef<HTMLElement | null>(null);
  const place = useCallback((placing: boolean) => setBusy(placing ? 'placing' : null), []);
  const capture = useCallback(async () => {
    if (!mapElement.current) return;
    setBusy('capturing');
    try {
      const file = await captureElement(mapElement.current);
      if (file) changeDraft(before => before && { ...before, files: [...before.files, file], problem: null });
    } catch (error) {
      changeDraft(before => before && { ...before, problem: messageOf(error) });
    } finally { setBusy(null); }
  }, []);

  const select = useCallback((note: Note | null) => setSelected(note?.id ?? null), []);
  const goTo = useCallback((note: Note) => { setSelected(note.id); if (note.point) setTarget({ point: note.point }); }, []);
  const showPanel = useCallback(() => setPanelRequests(count => count + 1), []);
  const value = useMemo(() => ({ available, projectId, notes, problem, mayAdd, mayChange, change, draft, write, setDraft, save, busy, place, capture, mapElement, selected, select, target, goTo, pins, showPins, panelRequests, showPanel }),
    [available, projectId, notes, problem, mayAdd, mayChange, change, draft, write, setDraft, save, busy, place, capture, selected, select, target, goTo, pins, panelRequests, showPanel]);
  return <NotesContext.Provider value={value}>{children}</NotesContext.Provider>;
}

export function useNotes() {
  const value = useContext(NotesContext);
  if (!value) throw new Error('useNotes must be used inside NotesProvider.');
  return value;
}
