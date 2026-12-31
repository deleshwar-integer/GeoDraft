import { useEffect, useState, type FormEvent } from 'react';
import type { ProjectMember } from '../../../../shared/projects/project-api';
import { SECTION_LIMITS, SECTION_STATUSES, type Section, type SectionFields, type SectionStatus } from '../../../../shared/sections/section-api';
import { cn } from '../../../shared/lib/cn';
import { Button, ConfirmDialog, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Field, Notice, SelectField, Textarea, TextInput, Tooltip } from '../../../shared/ui';
import { getMembers, useDrawing } from '../../projects';
import { useRun } from '../../run';
import { divideArea } from '../lib/divide';
import { nextSections, SECTION_COLORS, STATUS_TEXT } from '../lib/section-text';
import { useSections } from '../state/SectionsProvider';

const MOST_PARTS = 50;

function DivideDialog({ onClose }: { onClose(): void }) {
  const { sections, projectArea, change, open, problem } = useSections(), [text, setText] = useState('4'), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  const count = Number(text), valid = Number.isInteger(count) && count >= 2 && count <= MOST_PARTS, present = sections?.length ?? 0;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!projectArea || !sections || !valid) return;
    setBusy(true);
    const names = nextSections([], count);
    const made = await change({ remove: sections.map(section => section.id), add: divideArea(projectArea, count).map((area, i) => ({ ...names[i], area })) });
    setBusy(false);
    setFailed(!made);
    if (made) { open(null); onClose(); }
  };
  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent className="max-w-sm" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Divide the area</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => void submit(event)}>
        {failed && problem && <Notice tone="error">{problem}</Notice>}
        <Field label="Number of sections" hint="The DA boundary is divided into parts of the same size. Lines are not cut.">
          <TextInput autoFocus type="number" min={2} max={MOST_PARTS} step={1} required value={text} onChange={event => setText(event.target.value)} onFocus={event => event.target.select()} />
        </Field>
        {present > 0 && <Notice tone="warn">{present === 1 ? 'The section you have now is' : `The ${present} sections you have now are`} replaced, with status, people and notes. To be able to go back, make a checkpoint first.</Notice>}
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant={present ? 'destructive' : 'default'} disabled={busy || !valid}>{present ? 'Replace sections' : 'Divide'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

function EditDialog({ section, onClose }: { section: Section; onClose(): void }) {
  const { change, problem } = useSections(), { drawingId } = useRun(), projectId = useDrawing(drawingId)?.project.id;
  const [fields, setFields] = useState<Omit<SectionFields, 'area'>>({ name: section.name, color: section.color, status: section.status, responsible: section.responsible?.id ?? null, notes: section.notes });
  const [members, setMembers] = useState<ProjectMember[]>([]), [busy, setBusy] = useState(false), [failed, setFailed] = useState(false);
  useEffect(() => { if (projectId) getMembers(projectId).then(setMembers).catch(() => {}); }, [projectId]);
  const set = (changed: Partial<typeof fields>) => setFields(before => ({ ...before, ...changed }));
  // Someone who left the project stays responsible until another person is chosen.
  const people = [...(section.responsible && !members.some(member => member.id === section.responsible?.id) ? [section.responsible] : []), ...members.filter(member => member.active || member.id === section.responsible?.id)];
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const before: typeof fields = { ...section, responsible: section.responsible?.id ?? null }, after = { ...fields, name: fields.name.trim(), notes: fields.notes.trim() };
    // Only what changed is sent, so that a status someone else set meanwhile stays.
    const changed = Object.fromEntries(Object.entries(after).filter(([key, value]) => value !== before[key as keyof typeof fields]));
    if (!Object.keys(changed).length) return onClose();
    setBusy(true);
    const made = await change({ change: [{ id: section.id, ...changed }] });
    setBusy(false);
    setFailed(!made);
    if (made) onClose();
  };
  return <Dialog open onOpenChange={next => { if (!next) onClose(); }}>
    <DialogContent className="max-w-sm" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{section.name}</DialogTitle></DialogHeader>
      <form className="grid gap-4" onSubmit={event => void submit(event)}>
        {failed && problem && <Notice tone="error">{problem}</Notice>}
        <Field label="Section name"><TextInput autoFocus required maxLength={SECTION_LIMITS.name} value={fields.name} onChange={event => set({ name: event.target.value })} /></Field>
        <Field label="Colour" group>
          <div role="radiogroup" aria-label="Colour" className="flex gap-1.5">{SECTION_COLORS.map(({ color, name }) => <Tooltip key={color} content={name} side="top" size="sm">
            <button type="button" role="radio" aria-checked={fields.color === color} aria-label={name} onClick={() => set({ color })}
              className={cn('size-6 rounded-md border-2', fields.color === color ? 'border-surface-900' : 'border-transparent')} style={{ backgroundColor: color }} />
          </Tooltip>)}</div>
        </Field>
        <Field label="Status"><SelectField value={fields.status} onValueChange={value => set({ status: value as SectionStatus })}>
          {SECTION_STATUSES.map(item => <option key={item} value={item}>{STATUS_TEXT[item]}</option>)}
        </SelectField></Field>
        <Field label="Responsible person" hint="Someone who is a member of the project."><SelectField value={fields.responsible ?? 'nobody'} onValueChange={value => set({ responsible: value === 'nobody' ? null : value })}>
          <option value="nobody">Nobody</option>
          {people.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </SelectField></Field>
        <Field label="Notes"><Textarea rows={3} maxLength={SECTION_LIMITS.notes} value={fields.notes} onChange={event => set({ notes: event.target.value })} /></Field>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !fields.name.trim()}>Save</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}

export function SectionDialogs() {
  const { dialog, openDialog, change, showPanel } = useSections(), close = () => openDialog(null);
  if (dialog?.kind === 'divide') return <DivideDialog onClose={close} />;
  if (dialog?.kind === 'edit') return <EditDialog key={dialog.section.id} section={dialog.section} onClose={close} />;
  return <ConfirmDialog open={dialog?.kind === 'remove'} onOpenChange={open => { if (!open) close(); }} destructive confirmLabel="Delete section"
    title={dialog?.kind === 'remove' ? `Delete “${dialog.section.name}”?` : ''} description="Its name, status and notes go. The lines of the drawing stay."
    // The panel says why, when it did not work.
    onConfirm={() => { if (dialog?.kind === 'remove') void change({ remove: [dialog.section.id] }).then(made => { if (!made) showPanel(); }); }} />;
}
