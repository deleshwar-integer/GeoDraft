import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getLayerCatalog, getRunStatus, startRun, type LayerEntry, type RunInput } from '../api/run-api';
import { parseProgress, type RunProgress } from '../lib/progress';

const GEOJSON = 'application/geo+json';
export const RUN_ID_PATTERN = /^[0-9a-f]{32}$/;

export interface RunMessage {
  text: string;
  tone: 'info' | 'ok' | 'error';
}

/** Where the run workflow is: nothing open, extracting, opening a finished run, a run open, or the last attempt failed. */
export type RunPhase = 'idle' | 'extracting' | 'loading' | 'ready' | 'failed';

interface RunContextValue {
  /** The open run, or an empty string before one is open. */
  runId: string;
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
  runId: string;
  catalog: LayerEntry[];
  downloads: LayerEntry[];
}

const RunContext = createContext<RunContextValue | null>(null);

export function RunProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<OpenRun>({ runId: '', catalog: [], downloads: [] });
  const [message, setMessage] = useState<RunMessage>({ text: 'Choose a project boundary to start.', tone: 'info' });
  const [phase, setPhase] = useState<RunPhase>('idle');
  const [progress, setProgress] = useState<RunProgress | null>(null);
  const [busy, setBusy] = useState(false);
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
      if (mounted.current) setPhase('ready');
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

  const openRun = useCallback(async (id: string) => {
    if (!RUN_ID_PATTERN.test(id)) throw new Error('A run ID is 32 lowercase hex characters.');
    const entries = await getLayerCatalog(id);
    if (!mounted.current) return;
    setOpen({
      runId: id,
      catalog: entries.filter(entry => entry.type === GEOJSON),
      downloads: entries.filter(entry => entry.type !== GEOJSON),
    });
    setMessage({ text: 'Run loaded. Edit the road lines, then export the draft.', tone: 'ok' });
  }, []);

  const openSavedRun = useCallback((id: string) => guarded(() => openRun(id.trim()), 'loading'), [guarded, openRun]);

  const startExtraction = useCallback((input: RunInput) => guarded(async () => {
    setMessage({ text: 'Starting extraction…', tone: 'info' });
    const { id } = await startRun(input);
    for (;;) {
      const run = await getRunStatus(id);
      if (!mounted.current) return;
      if (run.status === 'success') return openRun(id);
      if (run.status !== 'running') throw new Error(run.report?.error || 'Extraction failed.');
      setMessage({ text: run.log || 'Extraction running…', tone: 'info' });
      setProgress(parseProgress(run.log));
      await new Promise(resolve => setTimeout(resolve, 1200));
    }
  }, 'extracting'), [guarded, openRun]);

  const value = useMemo(
    () => ({ ...open, message, phase, progress, busy, startExtraction, openSavedRun }),
    [open, message, phase, progress, busy, startExtraction, openSavedRun],
  );
  return <RunContext.Provider value={value}>{children}</RunContext.Provider>;
}

export function useRun() {
  const value = useContext(RunContext);
  if (!value) throw new Error('useRun must be used inside RunProvider.');
  return value;
}
