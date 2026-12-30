import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Redo2, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import { localFrame } from '../../../../shared/lib/geo-math';
import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { fitCulDeSac } from '../../lib/cul-de-sac';
import { IconButton } from '../IconButton';
import { useEditor } from '../../state/EditorProvider';
export function CulDeSacControls() {
  const {state,dispatch}=useEditor();
  const {doc,culPicks,culPoints,culOptions,culEditingId,culRepairing,culEditApproaches,culUndone}=state;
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
    <Notice>{culEditApproaches?'Drag green squares to align the picked approach edges. Choose Done editing edges to continue picking the bulb.':culPicks.length<2 ? 'Click the two opposite road edges on the straight approach.'
      : culPoints.length<3 ? 'Click three spaced points on the bulb boundary: upper side, far end, lower side ('+culPoints.length+'/3).'
      : 'Drag the three blue bulb handles to reshape, or the centre handle to move the bulb. Radius changes keep the joins tangent. Esc cancels.'}</Notice>
    {culPoints.length===3 && <Button size="sm" variant="secondary"
      onClick={()=>dispatch({type:'cul-options',options:{bulbFt:'',entryFt:'',exitFt:''}})}>Auto fit to picked points</Button>}
    <div className="grid grid-cols-3 gap-1.5">
      <Field label="Bulb R (ft)">
        <Input type="number" min="0" step="any" value={culOptions.bulbFt}
          placeholder={fit.radiusFt ? fit.radiusFt.toFixed(2) : 'Auto'} onChange={e=>set('bulbFt',e.target.value)} />
      </Field>
      <Field label="Entry R (ft)">
        <Input type="number" min="0" step="any" value={culOptions.entryFt} placeholder={fit.entryRadiusFt?fit.entryRadiusFt.toFixed(2):'Auto'} onChange={e=>set('entryFt',e.target.value)} />
      </Field>
      <Field label="Exit R (ft)">
        <Input type="number" min="0" step="any" value={culOptions.exitFt??''}
          placeholder={culOptions.entryFt || (fit.exitRadiusFt?fit.exitRadiusFt.toFixed(2):'Auto')} onChange={e=>set('exitFt',e.target.value)} />
      </Field>
    </div>
    {fit.center && <div role="group" aria-label="Move bulb centre" className="grid grid-cols-[1.6fr_repeat(4,1fr)] items-end gap-1">
      <Field label="Move (ft)">
        <Input type="number" min="0" step="any" value={stepFt} onChange={e=>setStepFt(e.target.value)} />
      </Field>
      {([['West',-1,0,ArrowLeft],['East',1,0,ArrowRight],['North',0,1,ArrowUp],['South',0,-1,ArrowDown]] as const).map(([label,east,north,icon])=>
        <IconButton key={label} label={`Move bulb ${label.toLowerCase()}`} icon={icon} disabled={!Number.isFinite(step)||step<=0}
          onClick={()=>nudge(east,north)} />)}
    </div>}
    {fit.apply && <p role="status" className="text-sm text-muted">Fitted bulb R {fit.radiusFt.toFixed(2)} ft; joins {fit.entryRadiusFt.toFixed(2)} / {fit.exitRadiusFt.toFixed(2)} ft.</p>}
    {culPoints.length===3 && fit.error && <Notice tone="warn">{fit.error}</Notice>}
    <div className="flex items-center gap-1">
      <Button size="sm" className="flex-1" disabled={!fit.apply||culEditApproaches} onClick={()=>dispatch({type:'apply-cul'})}>{culEditingId?'Update cul-de-sac':'Apply cul-de-sac'}</Button>
      <IconButton className="w-[24px]" label="Undo last pick" icon={Undo2} disabled={culEditingId?!culPoints.length:!culPicks.length} onClick={()=>dispatch({type:'cul-back'})} />
      <IconButton className="w-[24px]" label="Redo last pick" icon={Redo2} disabled={!culUndone.length} onClick={()=>dispatch({type:'cul-redo'})} />
      {culEditingId && <IconButton className="w-[24px]" label="Cancel changes" icon={X} onClick={()=>dispatch({type:'set-tool',tool:'select'})} />}
    </div>
    {fit.apply && !culEditingId && <p className="text-xs text-muted">For the outer outline, repeat with the outer edge pair.</p>}
  </div>;
}
