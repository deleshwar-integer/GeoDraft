import { Eye, UserRound } from 'lucide-react';
import { includesAccess } from '../../../../shared/projects/project-api';
import { Button, Notice } from '../../../shared/ui';
import { useEditing, useSaving } from '../state/EditorProvider';

/** Says why the open drawing cannot be changed, or that someone else would like to change it. */
export function EditingBanner() {
  const { state, problem, takeOver, ask, handOver, wanted } = useEditing();
  const { status, held } = useSaving();
  if (!wanted) return null;
  const waiting = held && <Notice tone="warn" className="rounded-none border-x-0 border-t-0">Edits from an earlier session are still in this browser. They are not saved, because: {held}</Notice>;
  if (!state) return problem ? <Notice tone="error" className="rounded-none border-x-0 border-t-0">Read-only, because the server did not say who is editing. {problem} Trying again…</Notice> : null;
  const { access, editor, mine, requestedBy } = state;

  if (mine) {
    return <>{waiting}{requestedBy && <Notice tone="warn" icon={<UserRound size={14} />} className="rounded-none border-x-0 border-t-0"
      action={<Button size="xs" disabled={status !== 'saved'} onClick={handOver}>{status === 'saved' ? 'Hand over' : 'Saving…'}</Button>}>
      {requestedBy.name} would like to edit this drawing.
    </Notice>}</>;
  }
  const mayEdit = includesAccess(access, 'editor');
  return <>{waiting}<Notice icon={<Eye size={14} />} className="rounded-none border-x-0 border-t-0" action={mayEdit && editor && <span className="flex gap-1.5">
    {requestedBy ? <span className="text-xs">Request sent</span> : <Button size="xs" variant="secondary" onClick={() => void ask()}>Ask to edit</Button>}
    {access === 'owner' && <Button size="xs" variant="secondary" onClick={() => void takeOver()}>Take over</Button>}
  </span>}>
    {editor ? `Read-only: ${editor.name} is editing this drawing.` : mayEdit ? 'Read-only, because this window was not used for a while. Click anywhere to continue editing.' : 'Read-only: you can view this project, but not change it.'}
  </Notice></>;
}
