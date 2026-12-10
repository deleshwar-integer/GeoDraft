import { useRun, type RunPhase } from '../../../modules/run';

const SHORT_ID = 8;

function summary(phase: RunPhase, runId: string) {
  switch (phase) {
    case 'extracting': return 'Extracting roads…';
    case 'loading': return 'Opening run…';
    case 'ready': return `Run ${runId.slice(0, SHORT_ID)} open`;
    case 'failed': return 'Last run failed';
    default: return 'No run open';
  }
}

/** The run's state in one line, for the footer. */
export function FooterRunStatus() {
  const { phase, runId } = useRun();
  return <span className="truncate" title={phase === 'ready' ? runId : undefined}>{summary(phase, runId)}</span>;
}
