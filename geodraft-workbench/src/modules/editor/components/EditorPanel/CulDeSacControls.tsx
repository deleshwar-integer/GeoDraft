import { useState } from 'react';
import { localFrame } from '../../../../shared/lib/geo-math';
import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { fitCulDeSac } from '../../lib/cul-de-sac';
import { useEditor } from '../../state/EditorProvider';
export function CulDeSacControls() {
  const {state,dispatch}=useEditor();
  const {doc,culPicks,culPoints,culOptions,culEditingId,culRepairing,culEditApproaches}=state;
  const fit=fitCulDeSac(doc,culPicks,culPoints,culOptions,culEditingId,culRepairing);
  const [stepFt,setStepFt]=useState('0.5');
  const step=Number(stepFt);
  function nudge(east:number,north:number){
    if(!fit.center||!Number.isFinite(step)||step<=0) return;
    const frame=localFrame(fit.center);
    dispatch({type:'cul-move-center',point:frame.toLngLat(east*step*0.3048,north*step*0.3048)});
  }
  const set=(key:'bulbFt'|'entryFt'|'exitFt',value:string)=>dispatch({type:'cul-options',options:{...culOptions,[key]:value}});
  return <div className="grid gap-2">
    {fit.approachNotes.map(note=><Notice key={note}>{note}</Notice>)}
    {culRepairing && <Notice tone="warn">Refit preview: the saved circle is being reconnected to the current road edges. Your drawing changes only when you choose Update.</Notice>}
    {culPicks.length>0&&!culEditingId&&<Button size="sm" variant="secondary"
      pressed={culEditApproaches}
      onClick={()=>dispatch({type:'set-cul-approach-edit',enabled:!culEditApproaches})}>
      {culEditApproaches?'Done editing edges':'Edit picked edges'}
    </Button>}
    <Notice>{culEditApproaches?'Drag green squares to align the picked approach edges. Choose Done editing edges to continue picking the bulb.':culPicks.length<2 ? 'Click the two opposite road edges on the straight approach. The bulb end is detected automatically.'
      : culPoints.length<3 ? 'Click three spaced points on the bulb boundary: upper side, far end, lower side ('+culPoints.length+'/3).'
      : 'Drag the three blue bulb handles to reshape, or the centre handle to move the bulb. Radius changes keep the joins tangent. Esc cancels.'}</Notice>
    {culPoints.length===3 && <Button size="sm" variant="secondary"
      onClick={()=>dispatch({type:'cul-options',options:{bulbFt:'',entryFt:'',exitFt:''}})}>Auto fit to picked points</Button>}
    <Field label="Bulb radius (ft; blank = fit three points)">
      <Input type="number" min="0" step="any" value={culOptions.bulbFt}
        placeholder={fit.radiusFt ? fit.radiusFt.toFixed(2) : 'Fit from clicks'} onChange={e=>set('bulbFt',e.target.value)} />
    </Field>
    <Field label="Entry radius (ft; blank = auto)">
      <Input type="number" min="0" step="any" value={culOptions.entryFt} placeholder={fit.entryRadiusFt?fit.entryRadiusFt.toFixed(2):'Auto'} onChange={e=>set('entryFt',e.target.value)} />
    </Field>
    <Field label="Exit radius (ft; blank = entry radius)">
      <Input type="number" min="0" step="any" value={culOptions.exitFt??''}
        placeholder={culOptions.entryFt || (fit.exitRadiusFt?fit.exitRadiusFt.toFixed(2):'Auto')} onChange={e=>set('exitFt',e.target.value)} />
    </Field>
    {fit.center && <>
      <Field label="Centre adjustment step (ft)">
        <Input type="number" min="0" step="any" value={stepFt} onChange={e=>setStepFt(e.target.value)} />
      </Field>
      <div role="group" aria-label="Move bulb centre" className="flex flex-wrap gap-1.5">
        {([['West',-1,0],['East',1,0],['North',0,1],['South',0,-1]] as const).map(([label,east,north])=>
          <Button key={label} size="sm" variant="secondary" disabled={!Number.isFinite(step)||step<=0}
            onClick={()=>nudge(east,north)}>{label}</Button>)}
      </div>
    </>}
    {fit.apply && <p role="status" className="text-sm text-muted">Fitted bulb R {fit.radiusFt.toFixed(2)} ft; joins {fit.entryRadiusFt.toFixed(2)} / {fit.exitRadiusFt.toFixed(2)} ft. Straight approach vertices are trimmed automatically.</p>}
    {culPoints.length===3 && fit.error && <Notice tone="warn">{fit.error}</Notice>}
    <Button size="sm" disabled={!fit.apply||culEditApproaches} onClick={()=>dispatch({type:'apply-cul'})}>{culEditingId?'Update cul-de-sac':'Apply cul-de-sac'}</Button>
    <Button size="sm" variant="secondary" disabled={!culPicks.length} onClick={()=>dispatch({type:'cul-back'})}>Undo last pick</Button>
    {culEditingId && <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'set-tool',tool:'select'})}>Cancel changes</Button>}
    <p className="text-sm text-muted">Repeat with the outer edge pair to create the outer outline. Different source layers place the connector in Observed road edges; matching layers keep that layer.</p>
  </div>;
}
