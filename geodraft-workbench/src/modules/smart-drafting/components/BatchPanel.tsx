import { useEffect, useState } from 'react';
import { Button, buttonVariants, Field, Notice, Progress, SectionLabel, Textarea } from '../../../shared/ui';
import { RUN_ID_PATTERN, useRun } from '../../run';
import { batchReportUrl, cancelBatch, getBatch, startBatch, type BatchStatus } from '../api/drafting-api';
import { useWorkspace } from '../state/SmartDraftingProvider';

const POLL_MS = 1500;

/** Check whole runs in the background. The result is a report. The saved runs and drafts stay as they are. */
export function BatchPanel() {
  const { runId } = useRun(), { preferences } = useWorkspace(), [text, setText] = useState(runId), [batch, setBatch] = useState<BatchStatus | null>(null), [problem, setProblem] = useState('');
  const runs = [...new Set(text.split(/[\s,;]+/).filter(Boolean))], wrong = runs.filter(id => !RUN_ID_PATTERN.test(id)), running = batch?.status === 'running';
  const id = batch?.id;

  useEffect(() => {
    if (!id || !running) return;
    const timer = setInterval(() => { getBatch(id).then(setBatch).catch((error: Error) => setProblem(error.message)); }, POLL_MS);
    return () => clearInterval(timer);
  }, [id, running]);

  const attempt = (work: Promise<BatchStatus>) => { setProblem(''); work.then(setBatch).catch((error: Error) => setProblem(error.message)); };
  return <section className="grid gap-2" aria-label="Batch analysis">
    <SectionLabel>Batch analysis</SectionLabel>
    <Field label="Run ids, one per line" hint={wrong.length ? `${wrong.length} of these are not run ids.` : 'The lines are checked as they were extracted, without your edits.'}>
      <Textarea value={text} rows={4} spellCheck={false} onChange={event => setText(event.target.value)} />
    </Field>
    <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={running || !runs.length || wrong.length > 0} onClick={() => attempt(startBatch({ runs, ...(Object.keys(preferences.limits).length > 0 && { settings: preferences.limits }) }))}>Check {runs.length} {runs.length === 1 ? 'run' : 'runs'}</Button>
      {running && <Button size="sm" variant="secondary" onClick={() => attempt(cancelBatch(batch.id))}>Stop</Button>}
    </div>
    {problem && <Notice tone="error">{problem}</Notice>}
    {batch && <>
      <Progress value={100 * batch.done / batch.total} aria-label="Runs checked" />
      <p role="status" className="text-sm text-surface-600">{batch.done} of {batch.total} runs checked{batch.status === 'cancelled' ? ', stopped' : ''}</p>
      <ul className="grid gap-1 text-sm">
        {batch.runs.map(item => <li key={item.run}><span className="font-mono">{item.run.slice(0, 8)}</span> {item.error ?? `${item.summary?.conditions ?? 0} findings, ${item.summary?.correctable ?? 0} with a suggested correction`}</li>)}
      </ul>
      {!running && batch.done > 0 && <a className={buttonVariants({ variant: 'secondary', size: 'sm' })} href={batchReportUrl(batch.id)} download>Download the report (CSV)</a>}
    </>}
  </section>;
}
