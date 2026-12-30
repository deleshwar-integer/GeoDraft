import { useEffect } from 'react';
import L from 'leaflet';
import { useMap } from '../../map';
import { useEditor } from '../state/EditorProvider';
import { useLatest } from './useLatest';
import { redrawEdgeSection } from '../lib/edge-redraw';
import { edgePath } from '../lib/local-edge-edit';
import { toLatLngs } from '../lib/leaflet-helpers';

export function useEdgeTrace(active:boolean){
  const map=useMap(),{state,dispatch}=useEditor(),latest=useLatest(state);
  const {tool,edgeTrace,doc,localControlCount}=state;
  useEffect(()=>{
    if(!active||tool!=='trace-edge') return;
    const container=map.getContainer(),previous=container.style.cursor,zoom=map.doubleClickZoom.enabled();
    container.style.cursor='crosshair';map.doubleClickZoom.disable();
    const click=(event:L.LeafletMouseEvent)=>{
      const current=latest.current,trace=current.edgeTrace,line=trace&&current.doc.lines[trace.id];
      if(!trace||!line) return;
      if(trace.start===null||trace.end===null){
        const nearest=edgePath(line).nearest([event.latlng.lng,event.latlng.lat]);
        const tolerance=map.distance(event.latlng,map.containerPointToLatLng(event.containerPoint.add(L.point(16,0))));
        if(nearest.error>tolerance) return;
      } else {
        const end=edgePath(line).at(trace.end);
        if(trace.points.length>1&&map.latLngToContainerPoint([end[1],end[0]]).distanceTo(event.containerPoint)<10){
          dispatch({type:'finish-edge-trace'});return;
        }
      }
      dispatch({type:'trace-edge-point',point:[event.latlng.lng,event.latlng.lat]});
    };
    const finish=()=>dispatch({type:'finish-edge-trace'});
    const undo=(event:L.LeafletMouseEvent)=>{L.DomEvent.preventDefault(event.originalEvent);dispatch({type:'trace-edge-undo'});};
    map.on('click',click).on('dblclick',finish).on('contextmenu',undo);
    return ()=>{map.off('click',click).off('dblclick',finish).off('contextmenu',undo);
      container.style.cursor=previous;if(zoom)map.doubleClickZoom.enable();};
  },[map,active,tool,dispatch,latest]);
  useEffect(()=>{
    if(!active||tool!=='trace-edge'||!edgeTrace||!doc.lines[edgeTrace.id]) return;
    const group=L.layerGroup().addTo(map),line=doc.lines[edgeTrace.id],path=edgePath(line);
    const marker=(point:[number,number],label:string,color:string)=>{
      const icon=L.divIcon({className:'',html:'<span style="display:block;width:10px;height:10px;background:'+color+';border:2px solid white"></span>',iconSize:[14,14],iconAnchor:[7,7]});
      return L.marker([point[1],point[0]],{icon,bubblingMouseEvents:false}).bindTooltip(label).addTo(group);
    };
    if(edgeTrace.start!==null) marker(path.at(edgeTrace.start),'Start: fixed connection','#16a34a');
    if(edgeTrace.end!==null){
      marker(path.at(edgeTrace.end),'End: click to finish','#ea580c').on('click',()=>dispatch({type:'finish-edge-trace'}));
      const preview=redrawEdgeSection(doc,edgeTrace,localControlCount);
      L.polyline(toLatLngs(preview.lines[line.id].points),{color:'#008cff',weight:2.5,interactive:false}).addTo(group);
      edgeTrace.points.slice(1).forEach((point,i)=>marker(point,'Trace point '+(i+1),'#d946ef'));
    }
    return ()=>{group.remove();};
  },[map,active,tool,edgeTrace,doc,localControlCount,dispatch]);
}
