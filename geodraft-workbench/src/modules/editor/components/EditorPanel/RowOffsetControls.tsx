import { useRowFieldReference } from '../../hooks/useRowFieldReference';
import { referenceGap } from '../../lib/row-field-reference';
import { culDeSacEdit } from '../../lib/cul-de-sac';
import { useMemo } from 'react';
import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { prepareRowOffset, detectRowGap, bocOffsetSource } from '../../lib/row-offset';
import { useEditor } from '../../state/EditorProvider';

export function RowOffsetControls() {
  const {state:{doc,rowOffset:options},dispatch}=useEditor();
  const field=useRowFieldReference();
  const fit=useMemo(()=>options?prepareRowOffset(doc,options):null,[doc,options]);
  if(!options) return <Notice>Click the edited BOC curve or cul-de-sac to build its parallel ROW.</Notice>;
  const saved=fit?.blockedPoint?culDeSacEdit(doc,options.sourceId):null;
  const repair=fit?.blockedPoint&&!saved?culDeSacEdit(doc,options.sourceId,true):null;
  const reference=options.reference;
  const measured=referenceGap(reference);
  const set=(change:Partial<typeof options>)=>dispatch({type:'set-row-offset',options:{...options,...change}});
  return <div className="grid gap-2">
    <Notice>Check the cyan ROW preview. Click existing ROW lines on the map to include or exclude them from replacement. Red dashed paths will be updated; their outer tails and external joints are kept.</Notice>
    {options.measurementBasis==='existing-row'&&<>
      <Field label="Existing perpendicular BOC?ROW gap (ft)"><Input type="number" readOnly value={Number(Number(options.gapFt).toFixed(6))}/></Field>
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
        const source=bocOffsetSource(doc,options.sourceId),detected=source&&detectRowGap(doc,source.points);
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
    <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'set-tool',tool:'row-offset'})}>Choose another BOC</Button>
    <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'set-tool',tool:'select'})}>Cancel</Button>
    <p className="text-xs text-muted">One Apply is one Undo step. BOC stays unchanged. Save edits stores the ROW result.</p>
  </div>;
}
