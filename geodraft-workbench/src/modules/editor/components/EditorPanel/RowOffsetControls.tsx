import { useRowFieldReference } from '../../hooks/useRowFieldReference';
import { referenceGap } from '../../lib/row-field-reference';
import { culDeSacEdit } from '../../lib/cul-de-sac';
import { useMemo } from 'react';
import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { prepareRowOffset, detectRowGap, bocOffsetSource } from '../../lib/row-offset';
import { matchRowApproaches } from '../../lib/row-around-curve';
import { rowForAllCurves } from '../../lib/row-for-all-curves';
import { useEditor } from '../../state/EditorProvider';

/** Shown until one BOC is picked: the ROW of every curve at once. */
function AllCurves() {
  const {state:{doc},dispatch}=useEditor();
  const {changed,current,skipped}=useMemo(()=>rowForAllCurves(doc),[doc]);
  return <div className="grid gap-2">
    <Notice>Give the ROW the shape of all BOC curves at once, or click one BOC curve or cul-de-sac on the map. Each keeps the gap it has now.</Notice>
    <Button size="sm" disabled={!changed.length} onClick={()=>dispatch({type:'apply-row-all'})}>
      {changed.length?`Apply to all BOC curves (${changed.length})`:'Apply to all BOC curves'}
    </Button>
    {!changed.length&&!skipped.length&&<p role="status" className="text-sm text-muted">{current.length?'The ROW already follows every BOC curve.':'There is no BOC curve to follow yet.'}</p>}
    {skipped.map(({id,reason})=><Notice key={id} tone="warn">{id}: {reason}</Notice>)}
  </div>;
}

export function RowOffsetControls() {
  const {state:{doc,rowOffset:options},dispatch}=useEditor();
  const field=useRowFieldReference();
  const fit=useMemo(()=>options?prepareRowOffset(doc,options):null,[doc,options]);
  if(!options) return <AllCurves/>;
  const saved=fit?.blockedPoint?culDeSacEdit(doc,options.sourceId):null;
  const repair=fit?.blockedPoint&&!saved?culDeSacEdit(doc,options.sourceId,true):null;
  const reference=options.reference;
  const measured=referenceGap(reference);
  const set=(change:Partial<typeof options>)=>dispatch({type:'set-row-offset',options:{...options,...change}});
  if(fit?.around){
    const [from,to]=fit.around.gapsFt.map(gap=>gap.toFixed(2));
    return <div className="grid gap-2">
      <Notice>The cyan ROW follows the BOC curve at the gap your drawing already has. The straight ROW lines stay where they are.</Notice>
      {fit.error?<Notice tone="warn">{fit.error}</Notice>:<p role="status" className="text-sm text-muted">
        {from===to?`BOC to ROW gap: ${from} ft.`:`BOC to ROW gap: ${from} ft on one road and ${to} ft on the other. It changes smoothly along the curve.`}
      </p>}
      {fit.around.rests.map(({of})=><p key={of} className="text-sm text-muted">{of} goes on past this curve. That part stays as a line of its own.</p>)}
      {fit.around.moved.map(({id})=><p key={id} className="text-sm text-muted">{id} also met this corner. It is joined to the new curve.</p>)}
      <p className="text-sm text-muted">Joins {options.replaceIds.join(' and ')}.</p>
      <Button size="sm" disabled={!!fit.error} onClick={()=>dispatch({type:'apply-row-offset'})}>Apply BOC shape to ROW</Button>
      <div className="flex gap-1.5">
        <Button size="sm" variant="secondary" className="flex-1" onClick={()=>dispatch({type:'set-tool',tool:'row-offset'})}>Choose another BOC</Button>
        <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'set-tool',tool:'select'})}>Cancel</Button>
      </div>
    </div>;
  }
  return <div className="grid gap-2">
    <Notice>Check the cyan ROW preview. Click existing ROW lines on the map to include or exclude them from replacement. Red dashed paths will be updated; their outer tails and external joints are kept.</Notice>
    {options.measurementBasis==='existing-row'&&<>
      <Field label="Existing perpendicular BOC to ROW gap (ft)"><Input type="number" readOnly value={Number(Number(options.gapFt).toFixed(6))}/></Field>
      <Notice>Gap measured from nearby parallel BOC and ROW lines. The preview follows the edited BOC at this perpendicular distance.</Notice>
    </>}
    {field.loading&&<Notice>Loading the GPKG widths saved with this run...</Notice>}
    {field.error&&<Notice tone="warn">{field.error}</Notice>}
    {reference&&measured&&<>
      <Field label={`GPKG perpendicular gap (${measured.unit})`}>
        <Input type="number" readOnly value={Number(measured.native.toFixed(6))} />
      </Field>
      <p className="text-sm text-muted">Source: uploaded GPKG, {reference.road}. Gap = (ROW width - BOC width) / 2 for the centred road model.</p>
      {reference.stations.map(station=><p key={station.fid} className="text-xs text-muted">
        Station {station.fid}: ROW {station.rowWidth} {measured.unit}, BOC {station.bocWidth} {measured.unit}.
      </p>)}
    </>}
    <div className="flex flex-wrap gap-1.5">
      <Button size="sm" variant="secondary" onClick={()=>set({side:options.side===1?-1:1})}>Flip side</Button>
      <Button size="sm" variant="secondary" onClick={()=>{
        const source=bocOffsetSource(doc,options.sourceId),detected=source&&(matchRowApproaches(doc,source)??detectRowGap(doc,source.points));
        if(detected)set({gapFt:String(detected.gapFt),measurementBasis:'existing-row',side:detected.side,replaceIds:detected.ids});
      }}>Find existing ROW lines</Button>
    </div>
    <p className="text-sm text-muted">{options.replaceIds.length?`Replacing ${options.replaceIds.length} ROW line(s): ${options.replaceIds.join(', ')}`:'Creating a new ROW line.'}</p>
    {options.replaceIds.map(id=><label key={id} className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked onChange={()=>dispatch({type:'toggle-row-offset-target',id})}/>Update ROW {id}
    </label>)}
    {!!options.replaceIds.length&&<Button size="sm" variant="secondary" onClick={()=>set({replaceIds:[]})}>Create new ROW instead</Button>}
    {fit&&'warning' in fit&&!!fit.warning&&<Notice tone="warn">{String(fit.warning)}</Notice>}
    {fit?.error?<Notice tone="warn">{fit.error}</Notice>:fit&&<p role="status" className="text-sm text-muted">
      {fit.checks.length} perpendicular samples measured. Maximum error {fit.maxErrorFt.toFixed(5)} ft (tolerance 0.01 ft).
    </p>}
    {(saved||repair)&&<>
      <Notice>Review BOC bend radii against your survey. No replacement radius is assumed.</Notice>
      <Button size="sm" variant="secondary" onClick={()=>dispatch({type:saved?'begin-cul-edit':'begin-cul-repair',id:options.sourceId})}>{saved?'Edit BOC bend radii':'Refit BOC joins and bend radii'}</Button>
    </>}
    <Button size="sm" disabled={!fit||!!fit.error||field.loading||!!field.error} onClick={()=>dispatch({type:'apply-row-offset'})}>
      {options.replaceIds.length?'Apply BOC shape to ROW':'Create parallel ROW'}
    </Button>
    <div className="flex gap-1.5">
      <Button size="sm" variant="secondary" className="flex-1" onClick={()=>dispatch({type:'set-tool',tool:'row-offset'})}>Choose another BOC</Button>
      <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'set-tool',tool:'select'})}>Cancel</Button>
    </div>
  </div>;
}
