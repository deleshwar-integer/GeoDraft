import { useState } from 'react';
import { localFrame } from '../../../../shared/lib/geo-math';
import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { fitCulDeSac } from '../../lib/cul-de-sac';
import { useEditor } from '../../state/EditorProvider';
export function CulDeSacControls() {
  const {state,dispatch}=useEditor();
  const {doc,culPicks,culPoints,culOptions,culEditingId}=state;
  const fit=fitCulDeSac(doc,culPicks,culPoints,culOptions,culEditingId);
  const [stepFt,setStepFt]=useState('0.5');
  const step=Number(stepFt);
  function nudge(east:number,north:number){
    if(!fit.center||!Number.isFinite(step)||step<=0) return;
    const frame=localFrame(fit.center);
    dispatch({type:'cul-move-center',point:frame.toLngLat(east*step*0.3048,north*step*0.3048)});
  }
  const set=(key:'bulbFt'|'entryFt'|'exitFt',value:string)=>dispatch({type:'cul-options',options:{...culOptions,[key]:value}});
  return <div className="grid gap-2">
    <Notice>{culPicks.length<2 ? 'Click the end segment of each of the two road edges leading into the bulb.'
      : culPoints.length<3 ? 'Click three spaced points on the bulb boundary: upper side, far end, lower side ('+culPoints.length+'/3).'
      : 'Drag the three blue bulb handles to reshape, or the centre handle to move the bulb. Radius changes keep the joins tangent. Esc cancels.'}</Notice>
    <Field label="Bulb radius (ft; blank = fit three points)">
      <Input type="number" min="0" step="any" value={culOptions.bulbFt}
        placeholder={fit.radiusFt ? fit.radiusFt.toFixed(2) : 'Fit from clicks'} onChange={e=>set('bulbFt',e.target.value)} />
    </Field>
    <Field label="Entry radius (ft; first picked edge)">
      <Input type="number" min="0" step="any" value={culOptions.entryFt} onChange={e=>set('entryFt',e.target.value)} />
    </Field>
    <Field label="Exit radius (ft; blank = entry radius)">
      <Input type="number" min="0" step="any" value={culOptions.exitFt??''}
        placeholder={culOptions.entryFt} onChange={e=>set('exitFt',e.target.value)} />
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
    {culPoints.length===3 && fit.error && <Notice tone="warn">{fit.error}</Notice>}
    <Button size="sm" disabled={!fit.apply} onClick={()=>dispatch({type:'apply-cul'})}>{culEditingId?'Update cul-de-sac':'Apply cul-de-sac'}</Button>
    <Button size="sm" variant="secondary" disabled={!culPicks.length} onClick={()=>dispatch({type:'cul-back'})}>Undo last pick</Button>
    {culEditingId && <Button size="sm" variant="secondary" onClick={()=>dispatch({type:'set-tool',tool:'select'})}>Cancel changes</Button>}
    <p className="text-sm text-muted">Repeat with the outer edge pair to create the outer outline. Different source layers place the connector in Observed road edges; matching layers keep that layer.</p>
  </div>;
}
