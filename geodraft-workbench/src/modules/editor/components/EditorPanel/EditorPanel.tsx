import { INTERSECTION_COPIES, intersectionCopies, type ReplicaMode } from '../../lib/replicate-line';
import { Copy, FlipHorizontal2, RotateCw } from 'lucide-react';
import { culDeSacEdit } from '../../lib/cul-de-sac';
import { touchedLineIds } from '../../lib/document-ops';
import { useState } from 'react';
import { Button, ConfirmDialog, Notice, SectionLabel, Skeleton, SkeletonRegion } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { CulDeSacControls } from './CulDeSacControls';
import { CornerControls } from './CornerControls';
import { DrawControls } from '../DrawControls';
import { EditActions } from '../EditActions';
import { SelectionSummary } from '../SelectionSummary';
import { ShortcutHelp } from '../ShortcutHelp';
import { ToolModeSwitch } from '../ToolModeSwitch';
import { useEditor } from '../../state/EditorProvider';

/** Sidebar content for the Edit tab. */
export function EditorPanel() {
  const { runId } = useRun();
  const { state, dispatch, saveFailed, saveEdits, revertToExtracted } = useEditor();
  const selected = touchedLineIds(state.selection);
  const culCandidates=selected.filter(id=>state.doc.lines[id]?.properties.cul_de_sac
    || Array.isArray(state.doc.lines[id]?.properties.source_line_ids));
  const culId=culCandidates.length===1?culCandidates[0]:null;
  const canEditCul=culId ? !!culDeSacEdit(state.doc,culId) : false;
  const canReplicate = state.tool === 'select' && selected.length === 1;
  const ready = !!runId && state.doc.layers.length > 0;
  const [lastSaved, setLastSaved] = useState<typeof state.doc | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  const replica = state.replica;
  const source = replica ? state.doc.lines[replica.id] : undefined;
  const copies = replica?.mode === 'intersection' && replica.anchor && source
    ? intersectionCopies(source, replica.anchor, replica.axes) : [];

  function beginReplica(mode: ReplicaMode) {
    dispatch({ type: 'begin-replica', id: selected[0], mode });
  }

  return <div className="grid gap-4">
    {!runId && <Notice>Extract roads or open a saved run first. Its road lines appear here for editing.</Notice>}
    {runId && !ready && <SkeletonRegion label="Loading the road lines" className="grid gap-2">
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-16 w-full" />
    </SkeletonRegion>}
    {state.restoredFrom && <Notice tone="warn">
      Edits you had not exported were restored from this browser ({new Date(state.restoredFrom).toLocaleString()}).
    </Notice>}
    {saveFailed && <Notice tone="error">This browser could not keep your edits. Export the draft before you leave.</Notice>}

    <section className="geodraft-edit-card grid gap-3" aria-label="Road editing tools">
      <SectionLabel>Road editing tools</SectionLabel>
      <ToolModeSwitch disabled={!ready} />
      {state.tool==='select' && culId && <>
        <Button size="sm" variant="secondary" disabled={!canEditCul}
          onClick={()=>dispatch({type:'begin-cul-edit',id:culId})}>Edit cul-de-sac</Button>
        {!canEditCul && <Notice tone="warn">This bulb or its linked road edges have been changed separately. Create a new cul-de-sac fit using the current edges.</Notice>}
      </>}
      {state.tool === 'draw' && ready && <DrawControls />}
      {state.tool === 'cut' && ready && <Notice>{state.cutStart ? 'Click the second cut point on the highlighted line. Esc cancels.' : 'Click the first cut point anywhere on a line.'}</Notice>}
      {state.tool === 'corner' && ready && <CornerControls />}
      {state.tool === 'cul-de-sac' && ready && <CulDeSacControls />}
      {replica?.mode === 'intersection' && state.tool === 'replica' && <>
        <Notice>{!replica.anchor ? 'Click the intersection center where the two road axes meet.'
          : replica.axes.length < 2 ? `Click a point along the centerline of road ${replica.axes.length + 1}.`
            : copies.length ? 'Review the three previews and uncheck any copy you want to skip.'
              : 'Pick a second road direction that crosses the first.'} Esc cancels.</Notice>
        {copies.length > 0 && <div className="grid gap-1.5">
          {INTERSECTION_COPIES.map((label, index) => <label key={label} className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={!replica.skipped.includes(index)}
              onChange={() => dispatch({ type: 'toggle-intersection-copy', index })} />
            {label}
          </label>)}
          <Button size="sm" disabled={replica.skipped.length === copies.length}
            onClick={() => dispatch({ type: 'apply-intersection-copies' })}>Apply {copies.length - replica.skipped.length} copies</Button>
        </div>}
        {replica.axes.length > 0 && <Button size="sm" variant="secondary"
          onClick={() => dispatch({ type: 'undo-intersection-pick' })}>Change last direction</Button>}
      </>}
      {state.replica && state.replica.mode !== 'intersection' && state.tool === 'replica' && <Notice>{
        state.replica.mode === 'rotate' ? 'Click the intersection center to rotate a copy 180°.'
          : state.replica.mode === 'mirror' ? (state.replica.anchor ? 'Click the second point on the mirror axis.' : 'Click the first point on the road centerline.')
            : (state.replica.anchor ? 'Click the destination of the base point.' : 'Click a base point on the selected line.')
      } Esc cancels.</Notice>}
      {canReplicate && <div role="group" aria-label="Replicate selected line" className="flex flex-wrap gap-1.5">
        <Button variant="secondary" size="sm" onClick={() => beginReplica('copy')}><Copy size={16} aria-hidden /> Copy</Button>
        <Button variant="secondary" size="sm" onClick={() => beginReplica('mirror')}><FlipHorizontal2 size={16} aria-hidden /> Mirror</Button>
        <Button variant="secondary" size="sm" onClick={() => beginReplica('rotate')}><RotateCw size={16} aria-hidden /> Rotate 180°</Button>
        <Button variant="secondary" size="sm" onClick={() => beginReplica('intersection')}><Copy size={16} aria-hidden /> Replicate to 3 corners</Button>
      </div>}
      <EditActions disabled={!ready} />
      <Button size="sm" disabled={!ready || !state.dirty} onClick={() => {
        if (saveEdits()) setLastSaved(state.doc);
      }}>Save edits</Button>
      {lastSaved === state.doc && !saveFailed && <p role="status" className="text-sm text-muted">Saved in this browser.</p>}
    </section>

    <section className="geodraft-edit-card grid gap-2" aria-label="Selection">
      <SectionLabel>Selection</SectionLabel>
      <SelectionSummary />
    </section>

    <ShortcutHelp />

    <Button variant="secondary" size="sm" disabled={!ready || (!state.dirty && !state.restoredFrom)}
      onClick={() => setConfirmingDiscard(true)}>
      Discard all edits
    </Button>
    <ConfirmDialog open={confirmingDiscard} onOpenChange={setConfirmingDiscard} destructive
      title="Discard all edits?"
      description="Every change you made goes away and the road lines go back to what the engine extracted. This cannot be undone."
      confirmLabel="Discard edits" cancelLabel="Keep editing" onConfirm={revertToExtracted} />
  </div>;
}
