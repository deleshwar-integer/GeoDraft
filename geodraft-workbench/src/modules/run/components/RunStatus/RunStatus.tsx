import { useEffect, useRef } from 'react';
import { Badge, Notice, Progress, type BadgeProps } from '../../../../shared/ui';
import { progressPercent } from '../../lib/progress';
import { useRun, type RunPhase } from '../../state/RunProvider';

const PHASES: Record<RunPhase, { label: string; tone: BadgeProps['tone'] }> = {
  preview: { label: 'Parcel preview', tone: 'info' },
  idle: { label: 'Not started', tone: 'neutral' },
  extracting: { label: 'Extracting', tone: 'info' },
  loading: { label: 'Opening run', tone: 'info' },
  ready: { label: 'Run open', tone: 'success' },
  failed: { label: 'Failed', tone: 'error' },
};

/** The run's state as a badge, the engine's stage as a progress bar while it works, and its last message. */
export function RunStatus() {
  const { message, phase, progress, busy, parcelEvents } = useRun();
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight;
  }, [parcelEvents.length]);
  const { label, tone } = PHASES[phase];
  return <div className="grid gap-2">
    <div className="flex items-center justify-between gap-2">
      <Badge tone={tone}>{label}</Badge>
      {progress && <span className="text-xs tabular-nums text-surface-500">Step {progress.step} of {progress.total}</span>}
    </div>
    {phase === 'extracting' && <Progress value={progress ? progressPercent(progress) : 0} aria-label="Extraction progress" />}
    <Notice tone={message.tone}>{message.text}</Notice>
    {parcelEvents.length > 0 && <section className="grid gap-2 rounded-xl border border-surface-700 p-3" aria-label="Parcel source activity">
      <div className="flex items-center justify-between gap-2 text-sm font-medium">
        <span>Parcel source log</span><Badge tone={busy ? 'info' : 'neutral'}>{busy ? 'Live' : 'Last search'}</Badge>
      </div>
      <div ref={log} role="log" aria-live="polite" aria-relevant="additions" className="max-h-64 overflow-y-auto">
        <ol className="grid gap-3 text-sm">
          {parcelEvents.map(event => <li key={`${event.sequence}:${event.timestamp}:${event.source ?? ''}`} className="grid gap-1 border-l-2 border-surface-700 pl-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {event.timestamp && <time className="text-surface-500" dateTime={event.timestamp}>{new Date(event.timestamp).toLocaleTimeString()}</time>}
              <Badge tone={event.status === 'error' ? 'error' : event.status === 'warning' ? 'warning' : event.status === 'success' ? 'success' : 'info'}>
                {event.status === 'running' ? 'In progress' : event.status === 'error' ? 'Unavailable' : event.status === 'warning' ? 'Notice' : event.status === 'success' ? 'Complete' : 'Info'}
              </Badge>
            </div>
            {event.source && (event.source_url?.startsWith('https://')
              ? <a className="font-medium underline underline-offset-2" href={event.source_url} target="_blank" rel="noreferrer">{event.source}</a>
              : <span className="font-medium">{event.source}</span>)}
            {event.county && <span className="text-xs text-surface-500">{event.county}</span>}
            <p className="break-words">{event.message}</p>
          </li>)}
        </ol>
      </div>
    </section>}
  </div>;
}
