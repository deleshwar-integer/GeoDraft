import { useEffect } from 'react';
import { useSaving } from '../state/EditorProvider';

/** For something that starts from what the server has: saves at once while `active`, and says why it has to wait, or null. */
export function useSavedFirst(active: boolean): string | null {
  const { status, problem, saveNow } = useSaving();
  useEffect(() => { if (active && status === 'unsaved') saveNow(); }, [active, status, saveNow]);
  if (status === 'saved') return null;
  if (status === 'conflict') return 'First choose on the Edit step which version of this drawing to keep.';
  return problem ? `Your latest edits are not saved yet. ${problem}` : 'Saving your latest edits…';
}
