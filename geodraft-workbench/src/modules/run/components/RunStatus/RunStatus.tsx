import { Badge, Notice, Progress, type BadgeProps } from '../../../../shared/ui';
import { progressPercent } from '../../lib/progress';
import { useRun, type RunPhase } from '../../state/RunProvider';

const PHASES: Record<RunPhase, { label: string; tone: BadgeProps['tone'] }> = {
  idle: { label: 'Not started', tone: 'neutral' },
  extracting: { label: 'Extracting', tone: 'info' },
  loading: { label: 'Opening run', tone: 'info' },
  ready: { label: 'Run open', tone: 'success' },
  failed: { label: 'Failed', tone: 'error' },
};

/** The run's state as a badge, the engine's stage as a progress bar while it works, and its last message. */
export function RunStatus() {
  const { message, phase, progress } = useRun();
  const { label, tone } = PHASES[phase];
  return <div className="grid gap-2">
    <div className="flex items-center justify-between gap-2">
      <Badge tone={tone}>{label}</Badge>
      {progress && <span className="text-xs tabular-nums text-surface-500">Step {progress.step} of {progress.total}</span>}
    </div>
    {phase === 'extracting' && <Progress value={progress ? progressPercent(progress) : 0} aria-label="Extraction progress" />}
    <Notice tone={message.tone}>{message.text}</Notice>
  </div>;
}
