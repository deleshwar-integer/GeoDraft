import { Button, Notice } from '../../../../shared/ui';
import { useSaving } from '../../state/EditorProvider';

/** What the engineer needs to know, or decide, about edits that are not saved. */
export function SavingNotices() {
  const { status, problem, kept, unusable, takeSaved, keepMine } = useSaving();
  return <>
    {status === 'conflict' && <div className="grid gap-1.5">
      <Notice tone="warn">
        This drawing was changed in another window or on another computer. Your latest edits are still here, but they are not saved.
      </Notice>
      <Button size="sm" onClick={() => void keepMine()}>Save my drawing over it</Button>
      <Button size="sm" variant="secondary" onClick={() => void takeSaved()}>Drop my latest edits and open the saved drawing</Button>
    </div>}
    {problem && status === 'opening' && <Notice tone="error">Your saved edits could not be loaded. {problem} Trying again…</Notice>}
    {problem && status !== 'opening' && <Notice tone="error">
      {problem} {status === 'saved' ? 'Try again.' : kept
        ? 'Your edits are kept in this browser until they can be saved.'
        : 'This browser could not keep your edits either. Export the draft before you leave.'}
    </Notice>}
    {unusable && <Notice tone="warn">
      This browser still has edits from an earlier session, but the server does not have the drawing they were made on, so they cannot be shown.
    </Notice>}
  </>;
}
