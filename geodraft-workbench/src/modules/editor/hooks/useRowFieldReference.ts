import { useEffect, useState } from 'react';
import { useRun } from '../../run';
import { useLayers } from '../../layers';
import { getLayer } from '../../layers/api/layer-api';
import { layerKey } from '../../layers/lib/layer-catalog';
import { useEditor } from '../state/EditorProvider';
import { resolveRowFieldReference } from '../lib/row-field-reference';

/** Read the field measurements saved with this run, rather than an unrelated current upload. */
export function useRowFieldReference() {
  const {runId,catalog}=useRun();
  const {runId:layersRun,layers}=useLayers();
  const {state:{doc,rowOffset,tool},dispatch}=useEditor();
  const sourceId=tool==='row-offset'&&rowOffset?.measurementBasis!=='existing-row'?rowOffset?.sourceId:undefined;
  const entry=catalog.find(entry=>layerKey(entry.name)==='plat_field_points');
  const cached=layersRun===runId?layers.find(layer=>layerKey(layer.entry.name)==='plat_field_points')?.data:undefined;
  const [status,setStatus]=useState<{sourceId:string;error:string;loading:boolean}|null>(null);
  useEffect(()=>{
    if(!sourceId)return;
    let cancelled=false;
    if(!entry){setStatus({sourceId,error:'This run has no saved GPKG field measurements. Upload/use the survey for this run before applying ROW.',loading:false});return;}
    setStatus({sourceId,error:'',loading:true});
    (cached?Promise.resolve(cached):getLayer(entry)).then(data=>{
      if(cancelled)return;
      const result=resolveRowFieldReference(doc,sourceId,data,entry.url);
      setStatus({sourceId,error:result.error,loading:false});
      if(result.reference)dispatch({type:'set-row-field-reference',sourceId,reference:result.reference});
    }).catch(()=>{if(!cancelled)setStatus({sourceId,error:'The saved GPKG measurements could not be loaded. Apply remains disabled.',loading:false});});
    return ()=>{cancelled=true;};
  },[sourceId,runId,entry,cached,doc,dispatch]);
  return status&&status.sourceId===sourceId?status:{sourceId:sourceId??'',error:'',loading:!!sourceId};
}
