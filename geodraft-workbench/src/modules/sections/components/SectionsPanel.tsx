import { Pencil, Plus, Scissors, SquareDashed, Trash2, Grid2x2, ZoomIn, type LucideIcon } from 'lucide-react';
import { SECTION_STATUSES, type Section, type SectionStatus } from '../../../../shared/sections/section-api';
import { cn } from '../../../shared/lib/cn';
import { Button, CheckboxField, Notice, SelectField, Spinner, Tooltip } from '../../../shared/ui';
import { STATUS_TEXT } from '../lib/section-text';
import { useSections } from '../state/SectionsProvider';

function IconButton({ icon: Icon, label, about, onClick }: { icon: LucideIcon; label: string; about: string; onClick(): void }) {
  return <Tooltip content={label} side="top" size="sm">
    <Button size="xs" variant="ghost" className="px-1" aria-label={`${label}: ${about}`} onClick={onClick}><Icon size={12} aria-hidden="true" /></Button>
  </Tooltip>;
}

/** The list of sections on the map's Sections card. `onLeave` closes the card, for what goes on elsewhere. */
export function SectionsPanel({ onLeave }: { onLeave(): void }) {
  const { sections, problem, mayEdit, mayReview, change, projectArea, view, current, open, setView, draw, openDialog } = useSections();
  const leave = (action: () => void) => () => { onLeave(); action(); };
  const done = sections?.filter(section => section.status === 'done').length ?? 0;

  const row = (section: Section) => {
    const { id, name, color, status, responsible, notes } = section, active = id === current?.id;
    return <li key={id} aria-current={active || undefined} className={cn('grid gap-1 rounded-md border p-1.5', active ? 'border-brand-500 bg-surface-50' : 'border-surface-200')}>
      <div className="flex items-center gap-1.5">
        <span className="size-3 shrink-0 rounded-sm" style={{ backgroundColor: color }} aria-hidden="true" />
        <button type="button" className="min-w-0 flex-1 truncate text-left text-xs font-medium text-surface-900 hover:underline" aria-label={`Open section: ${name}`} onClick={() => open(section)}>{name}</button>
        <IconButton icon={ZoomIn} label="Open and zoom to" about={name} onClick={() => open(section)} />
        {mayEdit && <>
          <IconButton icon={Pencil} label="Name, colour, person and notes" about={name} onClick={leave(() => openDialog({ kind: 'edit', section }))} />
          <IconButton icon={Scissors} label="Split with a line" about={name} onClick={leave(() => draw({ kind: 'split', section }))} />
          <IconButton icon={Trash2} label="Delete" about={name} onClick={leave(() => openDialog({ kind: 'remove', section }))} />
        </>}
      </div>
      <div className="flex items-center gap-2">
        {mayReview ? <SelectField size="sm" className="w-[7rem] shrink-0" aria-label={`Status of ${name}`} value={status} onValueChange={value => void change({ change: [{ id, status: value as SectionStatus }] })}>
          {SECTION_STATUSES.map(item => <option key={item} value={item}>{STATUS_TEXT[item]}</option>)}
        </SelectField> : <span className="shrink-0 text-2xs font-medium text-surface-700">{STATUS_TEXT[status]}</span>}
        <span className="min-w-0 truncate text-2xs text-surface-500">{responsible?.name ?? 'Nobody responsible'}</span>
      </div>
      {active && notes && <p className="whitespace-pre-line break-words text-2xs text-surface-700">{notes}</p>}
    </li>;
  };

  return <>
    <div className="flex items-center gap-2">
      <h2 className="text-xs font-semibold text-surface-900">Sections</h2>
      {!!sections?.length && <span className="text-2xs text-surface-500">{done} of {sections.length} done</span>}
      {current && <Button size="xs" variant="secondary" className="ml-auto" onClick={() => open(null)}>Whole drawing</Button>}
    </div>
    {problem && <Notice tone="error">{problem}</Notice>}
    {!sections && !problem && <Spinner label="Loading the sections" />}
    {sections?.length === 0 && <p className="text-2xs text-surface-500">None yet. A section is an area to work on by itself. The lines of the drawing stay whole.</p>}
    {!!sections?.length && <ul className="grid max-h-[45vh] gap-1 overflow-y-auto">{sections.map(row)}</ul>}
    {!!sections?.length && <div className="grid gap-1 border-t border-edge pt-1.5 text-2xs">
      <CheckboxField checked={view.shown} onCheckedChange={shown => setView({ shown })}>Outlines on the map</CheckboxField>
      {current && <>
        <CheckboxField checked={view.only} onCheckedChange={only => setView({ only })}>Show only “{current.name}”</CheckboxField>
        {/* What is hidden cannot be edited, so the lock is on then in any case. */}
        <CheckboxField checked={view.only || view.locked} disabled={view.only} onCheckedChange={locked => setView({ locked })}>Edit only inside “{current.name}”</CheckboxField>
      </>}
    </div>}
    {mayEdit && sections && <div className="grid grid-cols-2 gap-1.5 border-t border-edge pt-1.5">
      <Button size="xs" variant="secondary" disabled={!projectArea} onClick={leave(() => openDialog({ kind: 'divide' }))}><Grid2x2 size={12} aria-hidden="true" /> Divide the area</Button>
      <Button size="xs" variant="secondary" onClick={leave(() => draw({ kind: 'area' }))}>{sections.length ? <Plus size={12} aria-hidden="true" /> : <SquareDashed size={12} aria-hidden="true" />} Draw a section</Button>
    </div>}
  </>;
}
