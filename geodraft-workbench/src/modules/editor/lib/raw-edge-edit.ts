import { localFrame } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { culDeSacOwners } from './cul-de-sac';
import { translateVertices } from './document-ops';
import type { EditorDocument,VertexSelection } from './types';

/** Original per-vertex editing, with shared cul-de-sac endpoints moved together. */
export function moveRawEdgeVertices(doc:EditorDocument,vertices:VertexSelection,dLng:number,dLat:number,
  anchor?:{lineId:string;index:number;point:LngLat}):EditorDocument {
  const owners=culDeSacOwners(doc);
  const expanded:VertexSelection=Object.fromEntries(Object.entries(vertices).map(([id,indexes])=>[id,[...indexes]]));
  for(const [id,indexes] of Object.entries(vertices)){
    const line=doc.lines[id];
    if(!line) continue;
    for(const index of indexes){
      if(index!==0&&index!==line.points.length-1) continue;
      const frame=localFrame(line.points[index]);
      for(const owner of owners.get(id)??[]){
        const sources=doc.lines[owner].properties.source_line_ids;
        const members=[owner,...(Array.isArray(sources)?sources:[])];
        for(const otherId of members){
          if(otherId===id||typeof otherId!=='string'||!doc.lines[otherId])continue;
          const other=doc.lines[otherId];
          for(const end of [0,other.points.length-1]){
            if(Math.hypot(...frame.toLocal(other.points[end]))<0.005){
              expanded[otherId]=[...new Set([...(expanded[otherId]??[]),end])];
            }
          }
        }
      }
    }
  }
  let next=translateVertices(doc,expanded,dLng,dLat,anchor);
  if(anchor&&vertices[anchor.lineId]?.includes(anchor.index)){
    const source=doc.lines[anchor.lineId],point=source?.points[anchor.index];
    if(point&&(anchor.index===0||anchor.index===source.points.length-1)){
      const frame=localFrame(point);
      for(const [id,indexes] of Object.entries(expanded)){
        for(const index of indexes){
          if(id===anchor.lineId&&index===anchor.index)continue;
          if(Math.hypot(...frame.toLocal(doc.lines[id].points[index]))<0.005){
            const line=next.lines[id],points=[...line.points];points[index]=anchor.point;
            next={...next,lines:{...next.lines,[id]:{...line,points}}};
          }
        }
      }
    }
  }
  return next;
}
