import { useState, type FormEvent } from 'react';
import { CHECKPOINT_LIMITS, type Checkpoint } from '../../../../shared/draft/checkpoint-api';
import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Notice, Textarea, TextInput } from '../../../shared/ui';
import { usePreview, useSavedFirst, useSaving } from '../../editor';
import { useProjects } from '../../projects';
import { useRun } from '../../run';
import { makeCheckpoint } from '../api/checkpoints-api';
import { nextName } from '../lib/since-checkpoint';
import { useCheckpoints } from '../state/CheckpointsProvider';

/** Run what a dialog is for, and close it when that succeeds. */
function useSubmit(task: () => Promise<void>, onClose: () => void) {
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await task();
      onClose();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  };
  return { busy, problem, submit };
}

function MakeDialog({ onClose }: { onClose(): void }) {
  const { drawingId } = useRun(), { checkpoints, reload } = useCheckpoints(), projects = useProjects(), waiting = useSavedFirst(true);
  const [name, setName] = useState(() => nextName(checkpoints ?? [])), [comment, setComment] = useState('');
  const { busy, problem, submit } = useSubmit(async () => {
    await makeCheckpoint(drawingId, name.trim(), comment.trim());
    await reload();
    void projects.reload();
  }, onClose);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-sm" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>New checkpoint</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => void submit(event)}>
        {problem && <Notice tone="error">{problem}</Notice>}
        <Field label="Checkpoint name" hint="It keeps the drawing as it is now, so that you can come back to it.">
          <TextInput autoFocus required maxLength={CHECKPOINT_LIMITS.name} value={name} onChange={event => setName(event.target.value)} onFocus={event => event.target.select()} />
        </Field>
        <Field label="Comment (optional)">
          <Textarea rows={3} maxLength={CHECKPOINT_LIMITS.comment} value={comment} onChange={event => setComment(event.target.value)} />
        </Field>
        {waiting && <Notice>{waiting}</Notice>}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !!waiting || !name.trim()}>Save checkpoint</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function RestoreDialog({ checkpoint, onClose }: { checkpoint: Checkpoint; onClose(): void }) {
  const { restore } = useSaving(), { show } = usePreview(), { reload } = useCheckpoints(), projects = useProjects(), waiting = useSavedFirst(true);
  const { busy, problem, submit } = useSubmit(async () => {
    await restore(checkpoint.id);
    show(null);
    await reload();
    void projects.reload();
  }, onClose);
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-sm">
      <DialogHeader>
        <DialogTitle>Restore “{checkpoint.name}”?</DialogTitle>
        <DialogDescription>
          The drawing goes back to how it was on {new Date(checkpoint.createdAt).toLocaleString()}. Your present drawing is kept as a checkpoint first. To take this back, restore that one: Undo does not go past a restore.{' '}
          {checkpoint.sections === null ? 'This checkpoint holds no sections, so they stay as they are.' : 'Its sections go back too.'}
        </DialogDescription>
      </DialogHeader>
      <form className="grid gap-4" onSubmit={event => void submit(event)}>
        {problem && <Notice tone="error">{problem}</Notice>}
        {waiting && <Notice>{waiting}</Notice>}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !!waiting}>Restore</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function CheckpointDialogs() {
  const { dialog, openDialog } = useCheckpoints(), close = () => openDialog(null);
  if (dialog?.kind === 'make') return <MakeDialog onClose={close} />;
  return dialog && <RestoreDialog key={dialog.checkpoint.id} checkpoint={dialog.checkpoint} onClose={close} />;
}
