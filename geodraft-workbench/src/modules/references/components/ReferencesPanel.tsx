import { Plus, RefreshCw, Unlink, ZoomIn, type LucideIcon } from 'lucide-react';
import type { DrawingReference } from '../../../../shared/references/reference-api';
import { Button, CheckboxField, Notice, Spinner, Tooltip } from '../../../shared/ui';
import { useReferences } from '../state/ReferencesProvider';
import { VersionSelect } from './VersionSelect';

function IconButton({ icon: Icon, label, about, onClick }: { icon: LucideIcon; label: string; about: string; onClick(): void }) {
  return <Tooltip content={label} side="top" size="sm">
    <Button size="xs" variant="ghost" className="px-1" aria-label={`${label}: ${about}`} onClick={onClick}><Icon size={12} aria-hidden="true" /></Button>
  </Tooltip>;
}

/** The drawings underneath, on the map's References card. `onLeave` closes the card, for what goes on elsewhere. */
export function ReferencesPanel({ onLeave }: { onLeave(): void }) {
  const { references, loaded, problem, mayEdit, change, isShown, show, refresh, goTo, attach } = useReferences();
  const row = (reference: DrawingReference) => {
    const { id, drawing, checkpoint } = reference, state = loaded.get(id), shown = isShown(reference);
    const detach = mayEdit && <IconButton icon={Unlink} label="Detach" about={drawing?.name ?? 'drawing'} onClick={() => void change({ remove: id })} />;
    if (!drawing) return <li key={id} className="flex items-center gap-2 rounded-md border border-surface-200 p-1.5 text-2xs text-surface-500"><span className="flex-1">A drawing that is not shared with you</span>{detach}</li>;
    return <li key={id} className="grid gap-1 rounded-md border border-surface-200 p-1.5">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1 break-words"><CheckboxField checked={shown} onCheckedChange={visible => show(reference, visible)}>{drawing.name}</CheckboxField></div>
        {shown && <>
          <IconButton icon={ZoomIn} label="Zoom to" about={drawing.name} onClick={() => goTo(reference)} />
          <IconButton icon={RefreshCw} label="Load again" about={drawing.name} onClick={() => refresh(reference)} />
        </>}
        {detach}
      </div>
      <div className="flex items-center gap-2 text-2xs text-surface-500">
        <span className="min-w-0 flex-1 truncate">in {drawing.project}</span>
        {mayEdit ? <VersionSelect size="sm" className="w-[9rem] shrink-0" drawingId={drawing.id} label={`Version of ${drawing.name}`} value={checkpoint} onChange={next => void change({ change: { id, checkpoint: next } })} />
          : <span className="shrink-0">{checkpoint?.name ?? 'Latest version'}</span>}
      </div>
      {shown && state && !state.problem && !state.lines && <Spinner label={`Loading ${drawing.name}`} />}
      {shown && state?.problem && <Notice tone="error">{state.problem}</Notice>}
      {shown && state?.lines?.length === 0 && <p className="text-2xs text-surface-500">This drawing has no road lines.</p>}
    </li>;
  };

  return <>
    <div className="flex items-center gap-2">
      <h2 className="text-xs font-semibold text-surface-900">References</h2>
      {mayEdit && <Button size="xs" className="ml-auto" onClick={() => { onLeave(); attach(true); }}><Plus size={12} aria-hidden="true" /> Attach a drawing</Button>}
    </div>
    {problem && <Notice tone="error">{problem}</Notice>}
    {!references && !problem && <Spinner label="Loading the references" />}
    {references?.length === 0 && <p className="text-2xs text-surface-500">None yet. A reference shows the lines of another drawing underneath this one. They cannot be edited here, and are not exported.</p>}
    {!!references?.length && <ul className="grid max-h-[45vh] gap-1 overflow-y-auto">{references.map(row)}</ul>}
  </>;
}
