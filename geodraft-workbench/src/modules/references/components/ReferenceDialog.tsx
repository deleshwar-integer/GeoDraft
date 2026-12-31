import { useState, type FormEvent } from 'react';
import { Button, Combobox, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Field, Notice } from '../../../shared/ui';
import { useProjects } from '../../projects';
import { useRun } from '../../run';
import { useReferences } from '../state/ReferencesProvider';
import { VersionSelect } from './VersionSelect';

function AttachDialog() {
  const { references, change, problem, attach, showPanel } = useReferences(), { projects } = useProjects(), { drawingId } = useRun();
  const [drawing, setDrawing] = useState(''), [checkpoint, setCheckpoint] = useState<string | null>(null), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const attached = new Set(references?.map(reference => reference.drawing?.id));
  const options = (projects ?? []).filter(project => !project.archived).flatMap(project => project.drawings
    .filter(({ id, ready, archived }) => ready && !archived && id !== drawingId && !attached.has(id)).map(({ id, name }) => ({ value: id, label: name, sub: project.name })));
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    const made = await change({ add: { drawing, checkpoint } });
    setBusy(false);
    setFailed(!made);
    if (made) { attach(false); showPanel(); }
  };
  return <Dialog open onOpenChange={open => { if (!open) attach(false); }}>
    <DialogContent className="max-w-sm" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Attach a drawing</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => void submit(event)}>
        {failed && problem && <Notice tone="error">{problem}</Notice>}
        {options.length ? <Field label="Drawing" hint="Its lines show underneath, in their own place. They cannot be edited here." group>
          <Combobox value={drawing} onValueChange={id => { setDrawing(id); setCheckpoint(null); }} options={options} placeholder="Choose a drawing" searchPlaceholder="Search drawings and projects" />
        </Field> : <Notice>There is no other drawing that you can open.</Notice>}
        {drawing && <Field label="Version" hint="The latest version follows every edit. A checkpoint stays as it is." group>
          <VersionSelect drawingId={drawing} label="Version" value={checkpoint ? { id: checkpoint, name: '' } : null} onChange={setCheckpoint} />
        </Field>}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => attach(false)}>Cancel</Button>
          <Button type="submit" disabled={busy || !drawing}>Attach</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function ReferenceDialog() {
  return useReferences().attaching ? <AttachDialog /> : null;
}
