import { useState } from 'react';
import { Button, ConfirmDialog, Notice, Skeleton, SkeletonRegion } from '../../../../shared/ui';
import { layerKey, useLayers } from '../../../layers';
import { useRun } from '../../../run';
import { isEditableLayer } from '../../lib/types';
import { useEditing, useEditor, useSaving } from '../../state/EditorProvider';
import { RoadEditingTools } from './RoadEditingTools';
import { RowDetectCard } from './RowDetectCard';
import { SavingNotices } from './SavingNotices';

/** Sidebar content for the Edit tab. */
export function EditorPanel() {
  const { drawingId, runId } = useRun();
  const { runId: layersRunId, layers } = useLayers();
  const { state, dispatch } = useEditor();
  const saving = useSaving(), { wanted: hasCheckpoints } = useEditing();
  const ready = !!runId && state.doc.layers.length > 0;
  // The engine draws these lines from field widths, so a run without them has nothing to wait for.
  const nothingToEdit = !!runId && !ready && state.drawingId === drawingId && layersRunId === runId
    && !layers.some(({ entry, loading, data, error }) => isEditableLayer(layerKey(entry.name)) && (loading || data || error));
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  return <div className="grid gap-3">
    {!runId && <Notice>Extract roads or open a saved run first. Its road lines appear here for editing.</Notice>}
    {nothingToEdit && <Notice>This run has no BOC or ROW lines to edit, because it was extracted without field widths. Add the field data in Extract and run Stage 1 again.</Notice>}
    {runId && !ready && !nothingToEdit && <SkeletonRegion label="Loading the road lines" className="grid gap-2">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-16 w-full" />
    </SkeletonRegion>}
    {state.restoredFrom && <Notice tone="warn">
      This drawing opened with the edits saved {new Date(state.restoredFrom).toLocaleString()}.
    </Notice>}
    <SavingNotices />

    {state.readOnly && ready && <Notice>This drawing is read-only here. The line at the top says why.</Notice>}
    {!state.readOnly && <>{ready && <RowDetectCard />}
    <RoadEditingTools />

    <Button variant="secondary" size="sm" disabled={!ready || (!state.dirty && !state.restoredFrom) || (hasCheckpoints && saving.status !== 'saved')}
      onClick={() => setConfirmingDiscard(true)}>
      Discard all edits
    </Button></>}
    <ConfirmDialog open={confirmingDiscard} onOpenChange={setConfirmingDiscard} destructive
      title="Discard all edits?"
      description={`Every change you made goes away and the road lines go back to what the engine extracted. ${hasCheckpoints ? 'Your present drawing is kept as a checkpoint first.' : 'This cannot be undone.'}`}
      confirmLabel="Discard edits" cancelLabel="Keep editing" onConfirm={() => void saving.revertToExtracted()} />
  </div>;
}
