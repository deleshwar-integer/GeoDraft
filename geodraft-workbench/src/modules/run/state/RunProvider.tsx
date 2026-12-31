import type { FeatureCollection } from 'geojson';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getLayerCatalog, getRunReport, getRunStatus, previewParcels, startParcelPreview, getParcelPreview, startRun, type LayerEntry, type RunInput, type ParcelEvent } from '../api/run-api';
import type { SavedView } from '../../../../shared/projects/project-api';
import { openDrawing, useProjects } from '../../projects';
import { parseProgress, type RunProgress } from '../lib/progress';
import { regridStatus } from '../lib/regrid-status';

const GEOJSON = 'application/geo+json';
export const RUN_ID_PATTERN = /^[0-9a-f]{32}$/;

export interface RunMessage {
  text: string;
  tone: 'info' | 'ok' | 'error';
}

/** Where the run workflow is: nothing open, extracting, opening a finished run, a run open, or the last attempt failed. */
export type RunPhase = 'idle' | 'extracting' | 'loading' | 'ready' | 'failed' | 'preview';

interface RunContextValue {
  /** The open drawing, or an empty string before one is open. Its lines and edits are kept under this id. */
  drawingId: string;
  /** The extraction the drawing is based on. The first drawing of a run has the same id, a copy has one of its own. */
  runId: string;
  /** Where this person left the drawing, or null the first time. */
  view: SavedView | null;
  parcelPreview: FeatureCollection | null;
  parcelEvents: ParcelEvent[];
  loadParcelPreview(input: Parameters<typeof previewParcels>[0]): Promise<void>;
  clearParcelPreview(): void;
  /** Map layers the run produced. */
  catalog: LayerEntry[];
  /** Files such as the DXF drawing and the CAD package. */
  downloads: LayerEntry[];
  message: RunMessage;
  phase: RunPhase;
  /** The engine's current stage while extracting, otherwise null. */
  progress: RunProgress | null;
  busy: boolean;
  startExtraction(input: RunInput): Promise<void>;
  openSavedRun(id: string): Promise<void>;
}

interface OpenRun {
  drawingId: string;
  view: SavedView | null;
  runId: string;
  catalog: LayerEntry[];
  downloads: LayerEntry[];
}

const RunContext = createContext<RunContextValue | null>(null);

export function RunProvider({ children }: { children: ReactNode }) {
  const { available, reload } = useProjects();
  const [open, setOpen] = useState<OpenRun>({ drawingId: '', view: null, runId: '', catalog: [], downloads: [] });
  const [message, setMessage] = useState<RunMessage>({ text: 'Choose a project boundary to start.', tone: 'info' });
  const [phase, setPhase] = useState<RunPhase>('idle');
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [parcelEvents, setParcelEvents] = useState<ParcelEvent[]>([]);
  const [parcelPreview, setParcelPreview] = useState<FeatureCollection | null>(null);
  const previewVersion = useRef(0);
  const clearParcelPreview = useCallback(() => {
    previewVersion.current += 1;
    setParcelPreview(null);
  }, []);
  const running = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const guarded = useCallback(async (task: () => Promise<void>, working: RunPhase) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setPhase(working);
    setProgress(null);
    try {
      await task();
      if (mounted.current) setPhase(working === 'preview' ? 'preview' : 'ready');
    } catch (error) {
      if (mounted.current) {
        setPhase('failed');
        setMessage({ text: error instanceof Error ? error.message : String(error), tone: 'error' });
      }
    } finally {
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }, []);

  const openRun = useCallback(async (drawingId: string) => {
    if (!RUN_ID_PATTERN.test(drawingId)) throw new Error('A run ID is 32 lowercase hex characters.');
    const { runId: id, view } = available ? await openDrawing(drawingId) : { runId: drawingId, view: null };
    const [entries, report] = await Promise.all([getLayerCatalog(id), getRunReport(id).catch(() => null)]);
    if (!mounted.current) return;
    clearParcelPreview();
    setOpen({
      drawingId,
      view,
      runId: id,
      catalog: entries.filter(entry => entry.type === GEOJSON),
      downloads: entries.filter(entry => entry.type !== GEOJSON),
    });
    setParcelEvents(report?.parcels?.events ?? (report?.parcels?.sources ?? []).map((source, index) => ({
      sequence: index, timestamp: '', source: source.source, source_url: source.source_url,
      status: source.status === 'success' ? 'success' : source.status === 'unavailable' ? 'error' : 'warning',
      message: source.error ?? `${source.parcel_count ?? 0} outlines; ${source.status}${source.cached ? ' (cached)' : ''}.`,
    })));
    const parcelMessage = regridStatus(report);
    const parcelIssue = (report?.parcels && !['success', 'disabled'].includes(report.parcels.status)) || report?.regrid?.status === 'empty' || report?.regrid?.status === 'unavailable' || report?.regrid?.status === 'possibly_truncated';
    setMessage({ text: ['Run loaded. Edit the road lines, then export the draft.', parcelMessage].filter(Boolean).join(' '), tone: parcelIssue ? 'info' : 'ok' });
  }, [available, clearParcelPreview]);

  const loadParcelPreview = useCallback((input: Parameters<typeof previewParcels>[0]) => guarded(async () => {
    const version = ++previewVersion.current;
    setParcelPreview(null);
    setMessage({ text: 'Finding parcel sources and downloading outlines...', tone: 'info' });
    setParcelEvents([]);
    const { id } = await startParcelPreview(input);
    for (;;) {
      const state = await getParcelPreview(id);
      if (!mounted.current || version !== previewVersion.current) return;
      setParcelEvents(state.events);
      const lastEvent = state.events.at(-1);
      if (lastEvent) setMessage({ text: lastEvent.message, tone: 'info' });
      if (state.status === 'success' && state.result) {
        setParcelPreview(state.result.geojson);
        setMessage({ text: regridStatus({ parcels: state.result.report }), tone: state.result.report.status === 'success' ? 'ok' : 'info' });
        return;
      }
      if (state.status === 'failure') throw new Error(state.error || 'Parcel preview failed.');
      await new Promise(resolve => setTimeout(resolve, 750));
    }
  }, 'preview'), [guarded]);

  const openSavedRun = useCallback((id: string) => guarded(() => openRun(id.trim()), 'loading'), [guarded, openRun]);

  const startExtraction = useCallback((input: RunInput) => guarded(async () => {
    clearParcelPreview();
    setMessage({ text: 'Starting extraction…', tone: 'info' });
    setParcelEvents([]);
    const { id } = await startRun(input);
    for (;;) {
      const run = await getRunStatus(id);
      if (!mounted.current) return;
      if (run.parcel_events) setParcelEvents(run.parcel_events);
      if (run.status === 'success') {
        void reload();
        return openRun(id);
      }
      if (run.status !== 'running') throw new Error(run.report?.error || 'Extraction failed.');
      setMessage({ text: run.parcel_events?.at(-1)?.message || run.log || 'Extraction running…', tone: 'info' });
      setProgress(parseProgress(run.log));
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  }, 'extracting'), [guarded, openRun, clearParcelPreview, reload]);

  const value = useMemo(
    () => ({ ...open, message, phase, progress, busy, startExtraction, openSavedRun, parcelPreview, parcelEvents, loadParcelPreview, clearParcelPreview }),
    [open, message, phase, progress, busy, startExtraction, openSavedRun, parcelPreview, parcelEvents, loadParcelPreview, clearParcelPreview],
  );
  return <RunContext.Provider value={value}>{children}</RunContext.Provider>;
}

export function useRun() {
  const value = useContext(RunContext);
  if (!value) throw new Error('useRun must be used inside RunProvider.');
  return value;
}
