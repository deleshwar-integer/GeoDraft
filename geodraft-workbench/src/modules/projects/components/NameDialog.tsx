import { useState, type FormEvent } from 'react';
import { DETAIL_LIMITS } from '../../../../shared/projects/project-api';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Field, Notice, TextInput } from '../../../shared/ui';

interface NameDialogProps {
  title: string;
  label: string;
  hint?: string;
  initial: string;
  action: string;
  /** Why it has to wait, or null. */
  waiting?: string | null;
  /** The dialog closes when this succeeds, and shows the reason when it does not. */
  onSubmit(name: string): Promise<void>;
  onClose(): void;
}

export function NameDialog({ title, label, hint, initial, action, waiting, onSubmit, onClose }: NameDialogProps) {
  const [name, setName] = useState(initial), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await onSubmit(name.trim());
      onClose();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-sm" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{title}</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => void submit(event)}>
        {problem && <Notice tone="error">{problem}</Notice>}
        <Field label={label} hint={hint}>
          <TextInput autoFocus required maxLength={DETAIL_LIMITS.name} value={name} onChange={event => setName(event.target.value)} onFocus={event => event.target.select()} />
        </Field>
        {waiting && <Notice>{waiting}</Notice>}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !!waiting || !name.trim()}>{action}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
