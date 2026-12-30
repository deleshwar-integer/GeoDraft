import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';
import { fitCulDeSac } from '../lib/cul-de-sac';
import { toLatLngs } from '../lib/leaflet-helpers';
import { trackDrag } from '../map/drag-lifecycle';

export function useCulDeSacTool(visible: ReadonlySet<string>, active: boolean) {
  const map=useMap();
  const {state,dispatch}=useEditor();


  const {tool,doc,culRepairing,culEditingId,culPicks,culPoints,culOptions,culEditApproaches}=state;
  const showing=tool==='cul-de-sac';

  useEffect(()=>{
    if (!active || tool!=='cul-de-sac') return;
    const container=map.getContainer();
    const previous=container.style.cursor;
    container.style.cursor='crosshair';
    const zoom=map.doubleClickZoom.enabled();
    map.doubleClickZoom.disable();
    const click=(e:L.LeafletMouseEvent)=>{
      if (!culEditApproaches&&culPicks.length===2) dispatch({type:'cul-point',point:[e.latlng.lng,e.latlng.lat]});
    };
    map.on('click',click);
    return ()=>{map.off('click',click);container.style.cursor=previous;if(zoom) map.doubleClickZoom.enable();};
  },[map,active,tool,culPicks,culEditApproaches,dispatch]);
  useEffect(()=>{
    if (!active || !showing) return;
    const group=L.layerGroup().addTo(map);
    // Pick indicators are only needed while the construction is incomplete.
    if(culPoints.length<3) [...culPicks.map(p=>p.point),...culPoints].forEach((p,i)=>{
      L.circleMarker([p[1],p[0]],{radius:5,color:'#0284c7',fillOpacity:1,interactive:false})
        .bindTooltip(i<2 ? 'Edge '+(i+1) : 'Bulb point '+(i-1),{direction:'top'}).addTo(group);
    });
    if(culPicks.every(p=>visible.has(doc.lines[p.lineId]?.layer))) {
      const fit=fitCulDeSac(doc,culPicks,culPoints,culOptions,culEditingId,culRepairing);
      const previews=[0,1,2].map(i=>L.polyline(toLatLngs(fit.paths[i]??[]),{color:'#008cff',weight:3,interactive:false}).addTo(group));
      if(culPoints.length===3){
        const handle=(point: import('../../../shared/types/geo').LngLat,label:string,index:number|null)=>{
          const icon=L.divIcon({className:'',html:index===null
            ? '<span style="display:block;width:14px;height:14px;background:#f59e0b;border:2px solid white;border-radius:50%;box-shadow:0 0 0 1px #92400e"></span>'
            : '<span style="display:block;width:12px;height:12px;background:#008cff;border:2px solid white;box-shadow:0 0 0 1px #0369a1"></span>',iconSize:[16,16],iconAnchor:[8,8]});
          const marker=L.marker([point[1],point[0]],{icon,draggable:true,bubblingMouseEvents:false,keyboard:false})
            .bindTooltip(label).addTo(group);
          // Keep the marker alive during dragging; update geometry locally, commit the control on dragend.
          const update=(apply:boolean)=>{
            const ll=marker.getLatLng();
            const moved: import('../../../shared/types/geo').LngLat=[ll.lng,ll.lat];
            if(apply){
              if(index===null) dispatch({type:'cul-move-center',point:moved});
              else dispatch({type:'cul-move-point',index,point:moved});
              return;
            }
            let points=culPoints;
            let options=culOptions;
            if(index===null) {
              const dx=moved[0]-point[0],dy=moved[1]-point[1];
              points=culPoints.map(p=>[p[0]+dx,p[1]+dy]);
            } else {
              points=(fit.bulbPoints.length===3?fit.bulbPoints:culPoints).map((p,i)=>i===index?moved:p);
              options={...options,bulbFt:''};
            }
            const preview=fitCulDeSac(doc,culPicks,points,options,culEditingId,culRepairing);
            previews.forEach((line,i)=>{line.setLatLngs(toLatLngs(preview.paths[i]??[]));});
          };
          trackDrag(marker,{
            move:()=>update(false),
            drop:()=>update(true),
            reset:()=>previews.forEach((line,i)=>{line.setLatLngs(toLatLngs(fit.paths[i]??[]));}),
          });
        };
        (fit.bulbPoints.length===3?fit.bulbPoints:culPoints).forEach((point,i)=>handle(point,'Drag bulb point '+(i+1)+' to refit',i));
        if(fit.center) handle(fit.center,'Drag bulb centre',null);
      }
    }
    return ()=>{group.remove();};
  },[map,active,tool,doc,culPicks,culPoints,culOptions,culEditingId,culRepairing,showing,visible,dispatch]);
}
