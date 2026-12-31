import { CloudCheck, CloudUpload, TriangleAlert } from 'lucide-react';
import { cn } from '../../../shared/lib/cn';
import { Spinner, Tooltip } from '../../../shared/ui';
import { saveText } from '../lib/save-text';
import { useSaving } from '../state/EditorProvider';

/** Whether the open drawing is saved, for the page header. A click saves at once. */
export function SaveStatus() {
  const { status, problem, kept, saveNow } = useSaving();
  const { text, about, warn } = saveText(status, problem, kept), busy = status === 'opening' || status === 'saving';
  return <Tooltip content={about} side="bottom" align="end" size="sm">
    <button type="button" aria-live="polite" onClick={() => { if (status === 'unsaved') saveNow(); }}
      className={cn('flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium hover:bg-surface-200/60', warn ? 'text-error' : 'text-surface-700')}>
      {busy ? <Spinner /> : warn ? <TriangleAlert size={13} aria-hidden="true" /> : status === 'saved' ? <CloudCheck size={13} aria-hidden="true" /> : <CloudUpload size={13} aria-hidden="true" />}
      {text}
    </button>
  </Tooltip>;
}
