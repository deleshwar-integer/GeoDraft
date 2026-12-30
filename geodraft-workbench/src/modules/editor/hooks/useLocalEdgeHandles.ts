import { MEASURED_LAYERS } from '../lib/axial-move';
import { useEffect } from 'react';
import { useMapViewVersion } from '../../map/hooks/useMapViewVersion';
import L from 'leaflet';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';
import { culDeSacOwners } from '../lib/cul-de-sac';
import { automaticEdgeDetails, deformAutomaticDetail, deformLocalEdge, localEdgeControls } from '../lib/local-edge-edit';
import { touchedLineIds } from '../lib/document-ops';
import { editingScope } from '../lib/editing-scope';
import { trackDrag } from '../map/drag-lifecycle';
import type { LngLat } from '../../../shared/types/geo';
import type { DragPreviewRef } from './useEditableLines';

const dotIcon=L.divIcon({className:'gd-auto-detail',html:'<span style="display:block;width:7px;height:7px;background:#0f1419;border:1px solid white;border-radius:50%"></span>',iconSize:[9,9],iconAnchor:[4,4]});
const icon=L.divIcon({className:'gd-local-control',html:'<span style="display:block;width:11px;height:11px;background:#22c55e;border:2px solid white;box-shadow:0 0 0 1px #166534"></span>',iconSize:[15,15],iconAnchor:[7,7]});

export function useLocalEdgeHandles(preview:DragPreviewRef,visible:ReadonlySet<string>,active:boolean) {
  const map=useMap();
  const {state,dispatch}=useEditor();
  const {doc,selection,tool,localControlCount,culEditApproaches,culPicks,culEditingId}=state;
  const view = useMapViewVersion(active);
  useEffect(()=>{
    const early=tool==='cul-de-sac'&&culEditApproaches&&!culEditingId;
    if(!active||(tool!=='select'&&!early)) return;
    const owners=culDeSacOwners(doc);
    const ids=(early?culPicks.map(p=>p.lineId):touchedLineIds(selection)).filter(id=>(early||owners.has(id))&&doc.lines[id]&&visible.has(doc.lines[id].layer)&&!MEASURED_LAYERS.has(doc.lines[id].layer));
    if(!ids.length) return;
    const group=L.layerGroup().addTo(map);

    const shown=new Set<string>();
    const occupied:L.Point[]=[];
    let dotCount=0;
    const project=(point:LngLat):[number,number]=>{const p=map.latLngToContainerPoint([point[1],point[0]]);return [p.x,p.y];};
    for(const id of ids){
      const line=doc.lines[id];
      for(const control of localEdgeControls(line,localControlCount))occupied.push(L.point(...project(control.point)));
    }
    const addHandle=(id:string,control:{point:LngLat;distance:number},small:boolean)=>{
      const key=control.point.map(n=>n.toFixed(9)).join(',');
      if(shown.has(key))return;
      shown.add(key);
      const marker=L.marker([control.point[1],control.point[0]],{icon:small?dotIcon:icon,draggable:true,keyboard:false,bubblingMouseEvents:false})
        .bindTooltip(small?'Adjust this curve between the squares':'Drag to adjust this local section').addTo(group);
      const target=():LngLat=>{const p=marker.getLatLng();return [p.lng,p.lat];};
      let scope=doc;
      const moved=new Set<string>();
      trackDrag(marker,{
        start:()=>{scope=editingScope(doc,[id]);moved.clear();},
        move:()=>{
          const next=small?deformAutomaticDetail(scope,id,control.point,target(),localControlCount,early)
            :deformLocalEdge(scope,id,control.distance,target(),localControlCount,early);
          for(const member of next.order)if(next.lines[member]!==scope.lines[member])moved.add(member);
          for(const member of moved)preview.current?.show(member,next.lines[member].points);
        },
        drop:()=>{
          if(small)dispatch({type:'auto-edge-detail-drag',id,from:control.point,point:target()});
          else dispatch({type:'local-edge-drag',id,distance:control.distance,point:target()});
        },
        reset:()=>preview.current?.clear(),
      });
    };
    for(const id of ids){
      const line=doc.lines[id];
      for(const control of localEdgeControls(line,localControlCount))addHandle(id,control,false);
      for(const control of automaticEdgeDetails(line,project,localControlCount)){
        if(dotCount>=16)break;
        if(!map.getBounds().contains([control.point[1],control.point[0]]))continue;
        const p=L.point(...project(control.point));
        if(occupied.some(other=>other.distanceTo(p)<44))continue;
        occupied.push(p);dotCount++;addHandle(id,control,true);
      }
    }
    return ()=>{group.remove();};
  },[map,active,tool,doc,selection,localControlCount,culEditApproaches,culPicks,culEditingId,view,visible,preview,dispatch]);
}
