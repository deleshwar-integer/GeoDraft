import { useState } from 'react';
import { CopyPlus, Pencil, Share2 } from 'lucide-react';
import { includesAccess } from '../../../../shared/projects/project-api';
import { Button, Spinner, Tooltip } from '../../../shared/ui';
import { CheckpointsMenu } from '../../../modules/checkpoints';
import { SaveStatus } from '../../../modules/editor';
import { RenameDrawingDialog, ShareDialog, useDrawing } from '../../../modules/projects';
import { useRun } from '../../../modules/run';

interface TopHeaderBarProps {
  title: string;
  description: string;
  /** Null when the person may not copy the open drawing. */
  onSaveAs: (() => void) | null;
  /** Bring up the map, to look at a checkpoint. */
  onLook(): void;
}

/** The portal's sticky page header: the current step on the left, the open drawing on the right. */
export function TopHeaderBar({ title, description, onSaveAs, onLook }: TopHeaderBarProps) {
  const { drawingId, runId, busy, phase } = useRun(), opened = useDrawing(drawingId), [dialog, setDialog] = useState<'share' | 'rename' | null>(null);
  const close = () => setDialog(null);
  return <header className="sticky top-0 z-40 flex h-[var(--app-header-h)] shrink-0 items-center gap-2 border-b border-surface-200 bg-surface-0 px-4">
    <h1 className="text-lg font-semibold tracking-tight text-surface-900">{title}</h1>
    <span className="hidden min-w-0 shrink-[3] truncate text-xs text-surface-500 sm:inline">{description}</span>
    <div className="ml-auto flex min-w-0 items-center gap-1.5">
      {opened && <Tooltip content={`${opened.project.name} / ${opened.drawing.name}`} side="bottom" size="sm">
        <span className="min-w-0 truncate text-xs text-surface-700">{opened.project.name} / <strong className="font-semibold text-surface-900">{opened.drawing.name}</strong></span>
      </Tooltip>}
      {opened && includesAccess(opened.project.access, 'editor') && <Tooltip content="Rename drawing" side="bottom" size="sm">
        <Button size="xs" variant="ghost" aria-label="Rename drawing" onClick={() => setDialog('rename')}><Pencil size={12} aria-hidden="true" /></Button>
      </Tooltip>}
      {drawingId && <SaveStatus />}
      <CheckpointsMenu onLook={onLook} />
      {onSaveAs && <Tooltip content="Save as copy (Ctrl+Shift+S)" side="bottom" size="sm">
        <Button size="xs" variant="ghost" aria-label="Save as copy" onClick={onSaveAs}><CopyPlus size={13} aria-hidden="true" /></Button>
      </Tooltip>}
      {opened?.project.access === 'owner' && <Button size="xs" variant="secondary" onClick={() => setDialog('share')}><Share2 size={12} aria-hidden="true" /> Share</Button>}
    </div>
    {opened && dialog === 'share' && <ShareDialog project={opened.project} onClose={close} />}
    {opened && dialog === 'rename' && <RenameDrawingDialog drawing={opened.drawing} onClose={close} />}
    <div className="flex shrink-0 items-center gap-2 rounded-full border border-surface-200 bg-surface-50 px-3 py-1 text-xs">
      {busy && <Spinner label={phase === 'extracting' ? 'Extracting roads' : 'Opening run'} />}
      {phase === 'failed' && <span role="status" className="text-error">Last run failed</span>}
      <span className="font-semibold uppercase tracking-wide text-surface-500">Run</span>
      <Tooltip content={runId} side="bottom" align="end" size="sm">
        <span className="font-mono text-surface-900">{runId ? runId.slice(0, 8) : 'none'}</span>
      </Tooltip>
    </div>
  </header>;
}
