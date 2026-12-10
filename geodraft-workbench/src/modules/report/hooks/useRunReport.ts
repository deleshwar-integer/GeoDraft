import { useCallback, useEffect, useState } from 'react';
import { getRunReport } from '../api/report-api';
import { buildReportView, type ReportView } from '../lib/report-model';

export type ReportState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; view: ReportView }
  | { status: 'error'; message: string };

/**
 * Loads the report of a run. It reloads when the run changes and when a run finishes (`busy` going false),
 * because the engine writes report.json at the end.
 */
export function useRunReport(runId: string, busy: boolean) {
  const [state, setState] = useState<ReportState>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!runId) { setState({ status: 'idle' }); return; }
    let cancelled = false;
    setState({ status: 'loading' });
    getRunReport(runId).then(
      raw => { if (!cancelled) setState({ status: 'ready', view: buildReportView(raw) }); },
      error => { if (!cancelled) setState({ status: 'error', message: error instanceof Error ? error.message : 'The report could not be loaded.' }); },
    );
    return () => { cancelled = true; };
  }, [runId, busy, attempt]);

  const reload = useCallback(() => setAttempt(value => value + 1), []);
  return { state, reload };
}
