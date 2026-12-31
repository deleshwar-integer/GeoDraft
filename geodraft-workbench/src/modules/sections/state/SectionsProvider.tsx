import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { includesAccess, type AccessLevel, type SectionsView } from '../../../../shared/projects/project-api';
import type { Section, SectionArea, SectionChanges } from '../../../../shared/sections/section-api';
import type { LngLat } from '../../../shared/types/geo';
import { useEditing, useEditor, usePreview } from '../../editor';
import { useLayers } from '../../layers';
import { useProjects } from '../../projects';
import { useRun } from '../../run';
import { changeSections, getSections } from '../api/sections-api';
import { crossesItself, splitArea } from '../lib/divide';
import { projectArea } from '../lib/project-area';
import { nextSections } from '../lib/section-text';

/** What the engineer is drawing on the map. */
export type SectionDrawing = { kind: 'area' } | { kind: 'split'; section: Section };
type SectionDialog = { kind: 'divide' } | { kind: 'edit' | 'remove'; section: Section };

interface SectionsContextValue {
  /** False without a database, or while no drawing is open. */
  available: boolean;
  /** Null until they are loaded. While a checkpoint is on screen, its sections. */
  sections: Section[] | null;
  problem: string | null;
  reload(): Promise<void>;
  mayEdit: boolean;
  /** Whether this person may say how far a section is. */
  mayReview: boolean;
  /** Returns whether it worked. `problem` says why not. */
  change(changes: SectionChanges): Promise<boolean>;
  /** The DA boundary, or null while it is not loaded. */
  projectArea: SectionArea | null;
  view: SectionsView;
  current: Section | null;
  /** Work on one section, or on the whole drawing with null. */
  open(section: Section | null): void;
  setView(change: Partial<Omit<SectionsView, 'current'>>): void;
  /** Where the map should go. A new object for each request. */
  target: { area: SectionArea } | null;
  drawing: SectionDrawing | null;
  draw(drawing: SectionDrawing | null): void;
  /** Use what was drawn. Returns why that is not possible, or null. */
  finish(points: readonly LngLat[]): Promise<string | null>;
  dialog: SectionDialog | null;
  openDialog(dialog: SectionDialog | null): void;
  /** Grows with every request to show the panel. */
  panelRequests: number;
  showPanel(): void;
}

/** How the sections look in a drawing nobody opened a section in. */
export const WHOLE_DRAWING: SectionsView = { current: null, only: false, locked: false, shown: true };
const SectionsContext = createContext<SectionsContextValue | null>(null);

export function SectionsProvider({ children }: { children: ReactNode }) {
  const { drawingId, view: savedView } = useRun(), { available: hasDatabase } = useProjects(), { layers } = useLayers();
  const { state: { session, doc }, dispatch } = useEditor(), { state: editing } = useEditing(), { preview } = usePreview();
  const available = hasDatabase && !!drawingId;
  const [loaded, setLoaded] = useState<{ drawingId: string; sections: Section[] } | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [view, changeView] = useState(WHOLE_DRAWING), [target, setTarget] = useState<{ area: SectionArea } | null>(null);
  const [drawing, draw] = useState<SectionDrawing | null>(null), [dialog, openDialog] = useState<SectionDialog | null>(null), [panelRequests, setPanelRequests] = useState(0);

  const attempt = useCallback(async (task: () => Promise<Section[]>) => {
    try {
      const sections = await task();
      setLoaded({ drawingId, sections });
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, [drawingId]);
  const reload = useCallback(async () => { if (available) await attempt(() => getSections(drawingId)); }, [available, drawingId, attempt]);
  // A session starts when the saved drawing is read again, for example after a restore. Others may have changed the sections meanwhile.
  useEffect(() => {
    void reload();
    const load = () => void reload();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [reload, session]);
  useEffect(() => {
    changeView(savedView?.sections ?? WHOLE_DRAWING);
    setTarget(null);
    setProblem(null);
    openDialog(null);
  }, [drawingId, savedView]);

  const change = useCallback(async (changes: SectionChanges) => {
    if (await attempt(() => changeSections(drawingId, changes))) return true;
    // Someone else may have changed them. The reason stays on screen.
    await getSections(drawingId).then(sections => setLoaded({ drawingId, sections })).catch(() => {});
    return false;
  }, [drawingId, attempt]);

  const own = loaded?.drawingId === drawingId ? loaded.sections : null;
  const sections = preview?.sections ?? own;
  const current = sections?.find(section => section.id === view.current) ?? null;
  const mayDo = (access: AccessLevel) => available && !preview && !!editing && includesAccess(editing.access, access);
  const mayEdit = mayDo('editor'), mayReview = mayDo('reviewer');
  useEffect(() => { if (!mayEdit) draw(null); }, [mayEdit, drawingId]);

  const open = useCallback((section: Section | null) => {
    changeView(before => ({ ...before, current: section?.id ?? null, ...(!section && { only: false, locked: false }) }));
    if (section) setTarget({ area: section.area });
  }, []);
  const setView = useCallback((change: Partial<SectionsView>) => changeView(before => ({ ...before, ...change })), []);

  // What is hidden must not change by accident either.
  const limited = view.only || view.locked ? current : null;
  useEffect(() => { dispatch({ type: 'set-edit-area', editArea: limited && { name: limited.name, area: limited.area } }); }, [dispatch, limited]);

  const finish = useCallback(async (points: readonly LngLat[]) => {
    if (!drawing || !own) return null;
    let changes: SectionChanges;
    const [next] = nextSections(own, 1);
    if (drawing.kind === 'area') {
      if (points.length < 3) return 'Click at least three corners.';
      if (crossesItself(points, true)) return 'The outline crosses itself. Take the last corners back with Backspace.';
      changes = { add: [{ ...next, area: [[...points]] }] };
    } else {
      const { id, area, status } = drawing.section, parts = splitArea(area, points);
      if (!parts) return `The line has to go through “${drawing.section.name}” from one side to the other, without crossing itself.`;
      changes = { change: [{ id, area: parts[0] }], add: [{ ...next, area: parts[1], status }] };
    }
    if (await change(changes)) draw(null);
    return null;
  }, [drawing, own, change]);

  const boundary = layers.find(layer => layer.entry.name === 'boundary.geojson')?.data;
  const whole = useMemo(() => projectArea(boundary, doc.drafting), [boundary, doc.drafting]);
  const showPanel = useCallback(() => setPanelRequests(count => count + 1), []);
  const value = useMemo(() => ({ available, sections, problem, reload, mayEdit, mayReview, change, projectArea: whole, view, current, open, setView, target, drawing, draw, finish, dialog, openDialog, panelRequests, showPanel }),
    [available, sections, problem, reload, mayEdit, mayReview, change, whole, view, current, open, setView, target, drawing, finish, dialog, panelRequests, showPanel]);
  return <SectionsContext.Provider value={value}>{children}</SectionsContext.Provider>;
}

export function useSections() {
  const value = useContext(SectionsContext);
  if (!value) throw new Error('useSections must be used inside SectionsProvider.');
  return value;
}
