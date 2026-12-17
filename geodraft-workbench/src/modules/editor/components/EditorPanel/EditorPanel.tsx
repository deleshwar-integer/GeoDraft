import { RowOffsetControls } from './RowOffsetControls';
import { SavedCurveControls } from './SavedCurveControls';
import { INTERSECTION_COPIES, intersectionCopies, type ReplicaMode } from '../../lib/replicate-line';
import { Copy, FlipHorizontal2, RotateCw } from 'lucide-react';
import { culDeSacEdit, selectedCulDeSac } from '../../lib/cul-de-sac';
import { touchedLineIds } from '../../lib/document-ops';
import { prepareRoadShift } from '../../lib/road-section-shift';
import { useMemo, useState } from 'react';
import { Button, ConfirmDialog, Notice, SectionLabel, Skeleton, SkeletonRegion } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { CulDeSacControls } from './CulDeSacControls';
import { CornerControls } from './CornerControls';
import { DrawControls } from '../DrawControls';
import { EditActions } from '../EditActions';
import { SelectionSummary } from '../SelectionSummary';
import { ShortcutHelp } from '../ShortcutHelp';
import { ToolModeSwitch } from '../ToolModeSwitch';
import { useEditor, useSaving } from '../../state/EditorProvider';
import { SavingNotices } from './SavingNotices';

/** Sidebar content for the Edit tab. */
export function EditorPanel() {
  const { runId } = useRun();
  const { state, dispatch } = useEditor();
  const saving = useSaving();
  const selected = touchedLineIds(state.selection);
  const culId=selectedCulDeSac(state.doc,selected);
  const canEditCul=culId ? !!culDeSacEdit(state.doc,culId) : false;
  const canRepairCul=culId?!!culDeSacEdit(state.doc,culId,true):false;
  const canReplicate = state.tool === 'select' && selected.length === 1 && !culId;
  const ready = !!runId && state.doc.layers.length > 0;
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);

  const replica = state.replica;
  const { doc, roadShift, tool } = state;
  const shiftSection = useMemo(() => tool === 'road-shift' && roadShift
    ? prepareRoadShift(doc, roadShift.id, roadShift.point) : null, [doc, roadShift, tool]);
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
      This drawing opened with your edits from {new Date(state.restoredFrom).toLocaleString()}.
    </Notice>}
    <SavingNotices />

    <section className="geodraft-edit-card grid gap-3" aria-label="Road editing tools">
      <SectionLabel>Road editing tools</SectionLabel>


      <ToolModeSwitch disabled={!ready} />


      {state.tool==='select'&&ready&&<p role="status" className="text-sm text-muted">Square anchors with automatic, spaced black points between them. Zoom in for finer editing.</p>}
      {state.tool==='trace-edge'&&!state.edgeTrace&&<Notice>Click the existing outline you want to redraw.</Notice>}

      {state.tool==='select'&&ready&&(selected.length===1||culId)&&<Button size="sm" variant="secondary"
        onClick={()=>dispatch({type:'begin-edge-trace',id:selected.length===1?selected[0]:culId!})}>Redraw selected edge</Button>}
      {state.tool==='trace-edge'&&state.edgeTrace&&<div className="grid gap-2">
        <Notice>{state.edgeTrace.start===null?'Click the start of the section on the highlighted edge.'
          :state.edgeTrace.end===null?'Click the end of the section on the same edge.'
          :'Now click along the visible curb from Start towards End. Finish updates this edge and keeps both ends connected.'}</Notice>
        {(state.edgeTrace.start===null||state.edgeTrace.end===null)&&<Button size="sm" variant="secondary"
          onClick={()=>dispatch({type:'trace-whole-edge'})}>Use whole edge</Button>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={state.edgeTrace.smooth}
          onChange={e=>dispatch({type:'trace-edge-smooth',smooth:e.target.checked})}/>Smooth traced curve</label>
        <p className="text-sm text-muted">{Math.max(0,state.edgeTrace.points.length-1)} trace points placed. Enter / double-click finishes; Backspace removes the last pick.</p>
        <Button size="sm" disabled={state.edgeTrace.points.length<2} onClick={()=>dispatch({type:'finish-edge-trace'})}>Finish edge edit</Button>
        <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'trace-edge-undo'})}>Remove last point</Button>
        <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'set-tool',tool:'select'})}>Cancel</Button>
      </div>}

      {state.tool==='select' && selected.length===1 && <SavedCurveControls id={selected[0]} />}
      {state.tool==='select' && culId && <>
        <Notice>Drag green squares to reshape a smooth local curve. Use Smooth selected edge to remove existing bumps while keeping the square positions.</Notice>
        <Button size="sm" variant="secondary"
          onClick={()=>dispatch({type:'smooth-local-edges',ids:selected})}>Smooth selected edge</Button>
        <div role="group" aria-label="Local edit detail" className="flex flex-wrap gap-1.5">
          {([[5,'Fewer'],[8,'Normal'],[12,'More'],[16,'Fine']] as const).map(([count,label])=><Button key={count} size="sm" variant="secondary"
            pressed={state.localControlCount===count}
            onClick={()=>dispatch({type:'set-local-control-count',count})}>{label} controls</Button>)}
        </div>
        <Button size="sm" variant="secondary" disabled={!canEditCul&&!canRepairCul}
          onClick={()=>dispatch({type:canEditCul?'begin-cul-edit':'begin-cul-repair',id:culId})}>
          Curve adjustment
        </Button>

        <p className="text-sm text-muted">Local edits save on drop and support Undo. Circle refit is optional and replaces local reshaping only after Update.</p>

      </>}
      {state.tool === 'draw' && ready && <DrawControls />}
      {tool === 'road-shift' && <Notice>{shiftSection
        ? 'Drag the midpoint handle to align the highlighted section. Cyan dots mark the limits. Orange centerline indicates unequal BOC offsets.'
        : roadShift ? 'No linked section found there. Click a centerline away from a junction.'
          : 'Click a centerline, BOC or ROW between intersections, then drag its midpoint handle.'} Esc cancels.</Notice>}
      {state.tool === 'cut' && ready && <Notice>{state.cutStart ? 'Click the second cut point on the highlighted line. Esc cancels.' : 'Click the first cut point anywhere on a line.'}</Notice>}
      {state.tool === 'corner' && ready && <CornerControls />}
      {state.tool === 'row-offset' && ready && <RowOffsetControls />}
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
      <EditActions disabled={!ready||state.tool==='trace-edge'||state.tool==='row-offset'} />
      <Button size="sm" disabled={!ready || saving.status !== 'unsaved'} onClick={saving.saveNow}>Save edits</Button>
      {ready && <p role="status" className="text-sm text-muted">{
        saving.status === 'saved' ? 'No unsaved edits.' : saving.status === 'saving' ? 'Saving…' : 'Not saved yet.'
      }</p>}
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
      confirmLabel="Discard edits" cancelLabel="Keep editing" onConfirm={() => void saving.revertToExtracted()} />
  </div>;
}
