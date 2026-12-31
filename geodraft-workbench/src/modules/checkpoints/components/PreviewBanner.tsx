import { History } from 'lucide-react';
import { Button, Notice } from '../../../shared/ui';
import { usePreview } from '../../editor';
import { useCheckpoints } from '../state/CheckpointsProvider';

/** Says that the map shows a checkpoint, not the drawing. */
export function PreviewBanner() {
  const { preview, show } = usePreview(), { mayRestore, openDialog } = useCheckpoints();
  if (!preview) return null;
  const { checkpoint } = preview;
  return <Notice tone="warn" icon={<History size={14} />} className="rounded-none border-x-0 border-t-0" action={<span className="flex gap-1.5">
    {mayRestore && <Button size="xs" onClick={() => openDialog({ kind: 'restore', checkpoint })}>Restore this</Button>}
    <Button size="xs" variant="secondary" onClick={() => show(null)}>Back to the drawing</Button>
  </span>}>
    You are looking at the checkpoint “{checkpoint.name}” from {new Date(checkpoint.createdAt).toLocaleString()}. The drawing itself has not changed.
  </Notice>;
}
