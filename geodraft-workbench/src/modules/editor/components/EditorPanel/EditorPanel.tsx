import { useState } from 'react';
import { Button, ConfirmDialog, Notice, Skeleton, SkeletonRegion } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { useEditor, useSaving } from '../../state/EditorProvider';
import { RoadEditingTools } from './RoadEditingTools';
import { RowDetectCard } from './RowDetectCard';
import { SavingNotices } from './SavingNotices';

/** Sidebar content for the Edit tab. */
export function EditorPanel() {
  const { runId } = useRun();
  const { state, dispatch } = useEditor();
  const saving = useSaving();
  const ready = !!runId && state.doc.layers.length > 0;
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  return <div className="grid gap-3">
    {!runId && <Notice>Extract roads or open a saved run first. Its road lines appear here for editing.</Notice>}
    {runId && !ready && <SkeletonRegion label="Loading the road lines" className="grid gap-2">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-16 w-full" />
    </SkeletonRegion>}
    {state.restoredFrom && <Notice tone="warn">
      This drawing opened with your edits from {new Date(state.restoredFrom).toLocaleString()}.
    </Notice>}
    <SavingNotices />

    {ready && <RowDetectCard />}
    <RoadEditingTools />

    <Button variant="secondary" size="sm" disabled={!ready || (!state.dirty && !state.restoredFrom)}
      onClick={() => setConfirmingDiscard(true)}>
      Discard all edits
    </Button>
    <ConfirmDialog open={confirmingDiscard} onOpenChange={setConfirmingDiscard} destructive
      title="Discard all edits?"
      description="Every change you made goes away and the road lines go back to what the engine extracted. This cannot be undone."
      confirmLabel="Discard edits" cancelLabel="Keep editing" onConfirm={() => void saving.revertToExtracted()} />
  </div>;
}
