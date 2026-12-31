import { useState } from 'react';
import { Eye, History, Plus, RotateCcw } from 'lucide-react';
import { Badge, Button, Notice, Popover, PopoverContent, PopoverTrigger, Spinner } from '../../../shared/ui';
import { usePreview, useSaving } from '../../editor';
import { sinceCheckpoint } from '../lib/since-checkpoint';
import { useCheckpoints } from '../state/CheckpointsProvider';

/** The header's button that says how far the last checkpoint is, and the list behind it. `onLook` brings the map up. */
export function CheckpointsMenu({ onLook }: { onLook(): void }) {
  const { available, checkpoints, problem, reload, mayMake, mayRestore, look, openDialog } = useCheckpoints();
  const { revision } = useSaving(), { preview } = usePreview(), [open, setOpen] = useState(false);
  if (!available) return null;
  return <Popover open={open} onOpenChange={next => { setOpen(next); if (next) void reload(); }}>
    <PopoverTrigger asChild>
      <Button size="xs" variant="ghost"><History size={13} aria-hidden="true" /> {sinceCheckpoint(checkpoints, revision)}</Button>
    </PopoverTrigger>
    <PopoverContent align="end" className="grid max-h-[70vh] w-96 max-w-[90vw] gap-2 overflow-y-auto p-3" aria-label="Checkpoints">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold text-surface-900">Checkpoints</h2>
        {mayMake && <Button size="xs" className="ml-auto" onClick={() => { setOpen(false); openDialog({ kind: 'make' }); }}><Plus size={12} aria-hidden="true" /> New checkpoint</Button>}
      </div>
      {problem && <Notice tone="error">{problem}</Notice>}
      {!checkpoints && !problem && <Spinner label="Loading the checkpoints" />}
      {checkpoints?.length === 0 && <p className="text-xs text-surface-500">None yet. GeoDraft also makes one before a restore, before all edits are discarded, and when you export to CAD.</p>}
      {!!checkpoints?.length && !mayRestore && <p className="text-xs text-surface-500">Only the person who is editing the drawing can restore one.</p>}
      <ul className="grid gap-1.5">{checkpoints?.map(checkpoint => {
        const { id, name, comment, kind, author, createdAt } = checkpoint;
        return <li key={id} className="grid gap-1 rounded-md border border-surface-200 p-2">
          <div className="flex items-start gap-2">
            <span className="min-w-0 flex-1 break-words text-xs font-medium text-surface-900">{name}</span>
            {kind !== 'manual' && <Badge tone="outline">Automatic</Badge>}
          </div>
          {comment && <p className="whitespace-pre-line break-words text-xs text-surface-700">{comment}</p>}
          <div className="flex items-center gap-1">
            <span className="min-w-0 flex-1 text-2xs text-surface-500">{new Date(createdAt).toLocaleString()}{author && ` · ${author}`}</span>
            <Button size="xs" variant="ghost" aria-label={`Preview: ${name}`} disabled={preview?.checkpoint.id === id}
              onClick={async () => { if (await look(checkpoint)) { setOpen(false); onLook(); } }}><Eye size={12} aria-hidden="true" /> Preview</Button>
            {mayRestore && <Button size="xs" variant="ghost" aria-label={`Restore: ${name}`} onClick={() => { setOpen(false); openDialog({ kind: 'restore', checkpoint }); }}><RotateCcw size={12} aria-hidden="true" /> Restore</Button>}
          </div>
        </li>;
      })}</ul>
    </PopoverContent>
  </Popover>;
}
