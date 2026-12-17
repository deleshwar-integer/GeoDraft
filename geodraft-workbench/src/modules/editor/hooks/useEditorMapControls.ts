import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';
import { touchedLineIds } from '../lib/document-ops';
import { useLatest } from './useLatest';

export function useEditorMapControls(active:boolean){
  const map=useMap(),{state,dispatch}=useEditor(),latest=useLatest(state);
  const request=state.mapViewRequest;
  useEffect(()=>{
    const report=()=>dispatch({type:'editor-map-zoom',zoom:map.getZoom()});
    report();map.on('zoomend',report);return ()=>{map.off('zoomend',report);};
  },[map,dispatch]);
  useEffect(()=>{
    if(!active||!request)return;
    if(request.kind==='focus'){
      const {doc,selection}=latest.current;
      const points=touchedLineIds(selection).flatMap(id=>doc.lines[id]?.points??[]);
      if(points.length)map.fitBounds(L.latLngBounds(points.map(p=>L.latLng(p[1],p[0]))),{padding:[50,50],maxZoom:24,animate:false});
    }else map.setZoom(Math.max(map.getMinZoom(),Math.min(24,map.getZoom()+(request.kind==='in'?1:-1))),{animate:false});
  },[map,active,request,latest]);
}
