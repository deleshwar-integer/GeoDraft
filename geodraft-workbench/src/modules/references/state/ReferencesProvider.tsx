import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { includesAccess } from '../../../../shared/projects/project-api';
import type { DrawingReference, ReferenceLines, ReferenceRequest } from '../../../../shared/references/reference-api';
import { useDrawing, useProjects } from '../../projects';
import { useRun } from '../../run';
import { changeReferences, getReferenceLines, getReferences } from '../api/references-api';

/** The lines of a reference: being read, read, or why they could not be. */
export interface LoadedReference {
  /** Which version was read. */
  version: string;
  lines: ReferenceLines['lines'] | null;
  problem: string | null;
}

interface ReferencesContextValue {
  /** False without a database, or while no drawing is open. */
  available: boolean;
  /** Null until they are loaded. */
  references: DrawingReference[] | null;
  loaded: ReadonlyMap<string, LoadedReference>;
  problem: string | null;
  mayEdit: boolean;
  /** Returns whether it worked. `problem` says why not. */
  change(request: ReferenceRequest): Promise<boolean>;
  isShown(reference: DrawingReference): boolean;
  /** For everyone when this person may edit the drawing, otherwise on their own screen only. */
  show(reference: DrawingReference, visible: boolean): void;
  /** Read the lines again, to see what changed in that drawing. */
  refresh(reference: DrawingReference): void;
  /** Where the map should go. A new object for each request. */
  target: { lines: ReferenceLines['lines'] } | null;
  goTo(reference: DrawingReference): void;
  attaching: boolean;
  attach(attaching: boolean): void;
  /** Grows with every request to show the panel. */
  panelRequests: number;
  showPanel(): void;
}

const ReferencesContext = createContext<ReferencesContextValue | null>(null);
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const versionOf = ({ checkpoint }: DrawingReference) => checkpoint?.id ?? 'latest';

export function ReferencesProvider({ children }: { children: ReactNode }) {
  const { drawingId } = useRun(), { available: hasDatabase } = useProjects(), project = useDrawing(drawingId)?.project;
  const available = hasDatabase && !!drawingId;
  const [list, setList] = useState<{ drawingId: string; references: DrawingReference[] } | null>(null), [problem, setProblem] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<ReadonlyMap<string, LoadedReference>>(new Map()), [own, setOwn] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [target, setTarget] = useState<ReferencesContextValue['target']>(null), [attaching, attach] = useState(false), [panelRequests, setPanelRequests] = useState(0);
  const references = list?.drawingId === drawingId ? list.references : null;
  const mayEdit = available && !!project && !project.archived && includesAccess(project.access, 'editor');

  const attempt = useCallback(async (task: () => Promise<DrawingReference[]>) => {
    try {
      const references = await task();
      setList({ drawingId, references });
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(messageOf(error));
      return false;
    }
  }, [drawingId]);
  useEffect(() => {
    if (!available) return;
    const load = () => void attempt(() => getReferences(drawingId));
    load();
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [available, drawingId, attempt]);
  const current = useRef(drawingId);
  useEffect(() => {
    current.current = drawingId;
    setLoaded(new Map());
    setOwn(new Map());
    setTarget(null);
    setProblem(null);
    attach(false);
  }, [drawingId]);

  const change = useCallback(async (request: ReferenceRequest) => {
    if (await attempt(() => changeReferences(drawingId, request))) return true;
    // Someone else may have changed them. The reason stays on screen.
    await getReferences(drawingId).then(references => setList({ drawingId, references })).catch(() => {});
    return false;
  }, [drawingId, attempt]);

  const isShown = useCallback((reference: DrawingReference) => !!reference.drawing && (own.get(reference.id) ?? reference.visible), [own]);
  const show = useCallback((reference: DrawingReference, visible: boolean) => {
    setOwn(before => new Map(before).set(reference.id, visible));
    // What is saved counts again afterwards, so that a later change by someone else shows.
    if (mayEdit) void change({ change: { id: reference.id, visible } }).finally(() => setOwn(before => { const next = new Map(before); next.delete(reference.id); return next; }));
  }, [mayEdit, change]);

  const refresh = useCallback((reference: DrawingReference) => {
    const version = versionOf(reference);
    const keep = (result: Pick<LoadedReference, 'lines' | 'problem'>) => setLoaded(before =>
      // Another drawing may be open by now, or another version chosen.
      current.current !== drawingId || before.get(reference.id)?.version !== version ? before : new Map(before).set(reference.id, { version, ...result }));
    setLoaded(before => new Map(before).set(reference.id, { version, lines: null, problem: null }));
    getReferenceLines(drawingId, reference.id).then(({ lines }) => keep({ lines, problem: null }), error => keep({ lines: null, problem: messageOf(error) }));
  }, [drawingId]);
  useEffect(() => {
    for (const reference of references ?? []) {
      if (isShown(reference) && loaded.get(reference.id)?.version !== versionOf(reference)) refresh(reference);
    }
  }, [references, isShown, loaded, refresh]);

  const goTo = useCallback((reference: DrawingReference) => {
    const lines = loaded.get(reference.id)?.lines;
    if (lines?.length) setTarget({ lines });
  }, [loaded]);
  const showPanel = useCallback(() => setPanelRequests(count => count + 1), []);
  const value = useMemo(() => ({ available, references, loaded, problem, mayEdit, change, isShown, show, refresh, target, goTo, attaching, attach, panelRequests, showPanel }),
    [available, references, loaded, problem, mayEdit, change, isShown, show, refresh, target, goTo, attaching, panelRequests, showPanel]);
  return <ReferencesContext.Provider value={value}>{children}</ReferencesContext.Provider>;
}

export function useReferences() {
  const value = useContext(ReferencesContext);
  if (!value) throw new Error('useReferences must be used inside ReferencesProvider.');
  return value;
}
