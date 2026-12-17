import { useEffect, useMemo } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';
import { prepareRowOffset } from '../lib/row-offset';
import { toLatLngs } from '../lib/leaflet-helpers';

export function useRowOffsetPreview(active:boolean) {
  const map=useMap();
  const {state:{doc,tool,rowOffset:options}}=useEditor();
  const fit=useMemo(()=>active&&tool==='row-offset'&&options?prepareRowOffset(doc,options):null,[active,tool,doc,options]);
  useEffect(()=>{
    if(!fit||!options)return;
    const group=L.layerGroup().addTo(map);
    if(fit.source)L.polyline(toLatLngs(fit.source.points),{color:'#ff00d4',weight:2,interactive:false}).addTo(group);
    for(const id of options.replaceIds){
      const line=doc.lines[id]; if(line)L.polyline(toLatLngs(line.points),{color:'#ef4444',weight:3,dashArray:'6 6',interactive:false}).addTo(group);
    }
    if(fit.blockedPoint){
      L.circleMarker([fit.blockedPoint[1],fit.blockedPoint[0]],{radius:8,color:'#f97316',weight:3,fill:false,interactive:false})
        .bindTooltip('BOC geometry blocks this ROW offset',{permanent:true,direction:'top'}).addTo(group);
    }
    if(!fit.error){
      L.polyline(toLatLngs(fit.points),{color:'#22d3ee',weight:3,interactive:false}).addTo(group);
      const stride=Math.max(1,Math.ceil(fit.checks.length/18));
      fit.checks.forEach((check,i)=>{
        if(i%stride)return;
        L.polyline(toLatLngs([check.from,check.to]),{color:'#facc15',weight:1,dashArray:'3 3',interactive:false})
          .bindTooltip(`${check.gapFt.toFixed(3)} ft`,{permanent:true,direction:'center'}).addTo(group);
      });
    }
    return ()=>{group.remove();};
  },[map,doc,fit,options]);
}
