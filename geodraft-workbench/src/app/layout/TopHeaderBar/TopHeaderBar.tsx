import { useState } from 'react';
import { Share2 } from 'lucide-react';
import { Button, Spinner, Tooltip } from '../../../shared/ui';
import { ShareDialog, useProjects } from '../../../modules/projects';
import { useRun } from '../../../modules/run';

interface TopHeaderBarProps {
  title: string;
  description: string;
}

/** The portal's sticky page header: the current step on the left, the open run on the right. */
export function TopHeaderBar({ title, description }: TopHeaderBarProps) {
  const { runId, busy, phase } = useRun(), { projects } = useProjects(), [sharing, setSharing] = useState(false);
  const project = runId ? projects?.find(item => item.drawings.some(drawing => drawing.id === runId)) : undefined;
  return <header className="sticky top-0 z-40 flex h-[var(--app-header-h)] shrink-0 items-center gap-3 border-b border-surface-200 bg-surface-0 px-4">
    <h1 className="text-lg font-semibold tracking-tight text-surface-900">{title}</h1>
    <span className="hidden truncate text-xs text-surface-500 sm:inline">{description}</span>
    {project && <span className="ml-auto truncate text-xs font-medium text-surface-700">{project.name} / {project.drawings.find(drawing => drawing.id === runId)!.name}</span>}
    {project?.access === 'owner' && <Button size="xs" variant="secondary" onClick={() => setSharing(true)}><Share2 size={12} aria-hidden="true" /> Share</Button>}
    {project && sharing && <ShareDialog project={project} onClose={() => setSharing(false)} />}
    <div className={`${project ? '' : 'ml-auto '}flex items-center gap-2 rounded-full border border-surface-200 bg-surface-50 px-3 py-1 text-xs`}>
      {busy && <Spinner label={phase === 'extracting' ? 'Extracting roads' : 'Opening run'} />}
      {phase === 'failed' && <span role="status" className="text-error">Last run failed</span>}
      <span className="font-semibold uppercase tracking-wide text-surface-500">Run</span>
      <Tooltip content={runId} side="bottom" align="end" size="sm">
        <span className="font-mono text-surface-900">{runId ? runId.slice(0, 8) : 'none'}</span>
      </Tooltip>
    </div>
  </header>;
}
