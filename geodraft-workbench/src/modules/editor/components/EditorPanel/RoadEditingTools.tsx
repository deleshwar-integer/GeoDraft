import { RowOffsetControls } from './RowOffsetControls';
import { SavedCurveControls } from './SavedCurveControls';
import { INTERSECTION_COPIES, intersectionCopies } from '../../lib/replicate-line';
import { Redo2, Save, Undo2 } from 'lucide-react';
import { culDeSacEdit, selectedCulDeSac } from '../../lib/cul-de-sac';
import { touchedLineIds } from '../../lib/document-ops';
import { prepareRoadShift } from '../../lib/road-section-shift';
import { activeRoadTool, ROAD_TOOLS, type RoadToolName } from '../../lib/road-tools';
import { useMemo } from 'react';
import { Button, Notice } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { CulDeSacControls } from './CulDeSacControls';
import { CornerControls } from './CornerControls';
import { DrawControls } from '../DrawControls';
import { EditActions } from '../EditActions';
import { HoveredName, HoveredNameProvider, IconButton } from '../IconButton';
import { SelectionSummary } from '../SelectionSummary';
import { ToolModeSwitch } from '../ToolModeSwitch';
import { useEditor, useSaving } from '../../state/EditorProvider';

interface RoadEditingToolsProps {
  /** Which tools may be used. Without it, all of them. */
  allows?(tool: RoadToolName): boolean;
  /** The page has a toolbar with the tools, undo, redo and save, so the card is there only while it has something to add. */
  toolbar?: boolean;
}

/** The road editing tools with the controls of the chosen one, and what is selected. Used by the Edit and the Drafting step. */
export function RoadEditingTools({ allows, toolbar = false }: RoadEditingToolsProps) {
  const { runId } = useRun();
  const { state, dispatch } = useEditor();
  const saving = useSaving();
  const selected = touchedLineIds(state.selection);
  const culId=selectedCulDeSac(state.doc,selected);
  const canEditCul=culId ? !!culDeSacEdit(state.doc,culId) : false;
  const canRepairCul=culId?!!culDeSacEdit(state.doc,culId,true):false;
  const ready = !!runId && state.doc.layers.length > 0;

  const replica = state.replica;
  const { doc, roadShift, tool } = state;
  const shiftSection = useMemo(() => tool === 'road-shift' && roadShift
    ? prepareRoadShift(doc, roadShift.id, roadShift.point) : null, [doc, roadShift, tool]);
  const source = replica ? state.doc.lines[replica.id] : undefined;
  const copies = replica?.mode === 'intersection' && replica.anchor && source
    ? intersectionCopies(source, replica.anchor, replica.axes) : [];

  const busy = !ready || tool === 'trace-edge' || tool === 'row-offset';
  const active = activeRoadTool(tool, state.drawMode);
  const title = ROAD_TOOLS.find(item => item.name === active)?.label ?? (tool === 'replica' ? 'Replicate line' : 'Draw');
  const saved = saving.status === 'saved' ? 'No unsaved edits.' : saving.status === 'saving' ? 'Saving…' : 'Not saved yet.';

  if (toolbar && (!ready || (tool === 'select' && !selected.length))) return null;

  return <HoveredNameProvider><section className="geodraft-edit-card grid gap-1" aria-label="Road editing tools">
    <h2 className="sr-only">{title}</h2>
    {!toolbar && <ToolModeSwitch />}
    <EditActions disabled={busy} redraws={!allows || allows('ROADOUTLINE')} />
    <div className="flex min-h-[18px] items-center">
      <p className="min-w-0 flex-1 truncate px-1 text-xs"><HoveredName idle={title} /></p>
      {!toolbar && <>
        <IconButton className="w-[24px]" label="Undo" keys="Ctrl+Z" icon={Undo2} disabled={busy || !state.past.length} onClick={() => dispatch({ type: 'undo' })} />
        <IconButton className="w-[24px]" label="Redo" keys="Ctrl+Y" icon={Redo2} disabled={busy || !state.future.length} onClick={() => dispatch({ type: 'redo' })} />
        <IconButton className="w-[24px]" label="Save edits" icon={Save} tone={saving.status === 'unsaved' ? 'primary' : 'plain'}
          disabled={!ready || saving.status !== 'unsaved'} onClick={saving.saveNow} />
        {ready && <span role="status" className="sr-only">{saved}</span>}
      </>}
    </div>
    {ready && <SelectionSummary />}

    {state.tool==='trace-edge'&&!state.edgeTrace&&<Notice>Click the existing outline you want to redraw.</Notice>}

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
      <Notice>Drag the green squares to reshape the curve.</Notice>
      <Button size="sm" variant="secondary"
        onClick={()=>dispatch({type:'smooth-local-edges',ids:selected})}>Smooth selected edge</Button>
      <div role="group" aria-label="Local edit detail" className="grid grid-cols-4 gap-1">
        {([[5,'Fewer'],[8,'Normal'],[12,'More'],[16,'Fine']] as const).map(([count,label])=><Button key={count} size="sm" variant="secondary" className="px-0" aria-label={`${label} controls`}
          pressed={state.localControlCount===count}
          onClick={()=>dispatch({type:'set-local-control-count',count})}>{label}</Button>)}
      </div>
      <Button size="sm" variant="secondary" disabled={!canEditCul&&!canRepairCul}
        onClick={()=>dispatch({type:canEditCul?'begin-cul-edit':'begin-cul-repair',id:culId})}>
        Curve adjustment
      </Button>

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
  </section></HoveredNameProvider>;
}
