import { localEdgeControls } from './local-edge-edit';
import { culDeSacOwners } from './cul-de-sac';
import { touchedLineIds } from './document-ops';
import type { EditorDocument, EditorLine, Selection } from './types';

/** Past this many vertex handles the map becomes slow, so none are shown. */
export const MAX_VERTEX_HANDLES = 1500;
/** Midpoint handles are shown only for a few lines at a time. */
export const MAX_MIDPOINT_LINES = 4;

/** Samples inside an intact fitted arc are display geometry, with handles at the two joins. */
export function fittedArcInterior(line: EditorLine) {
  const interior = new Set<number>();
  const arcs = line.properties.corner_fit_arcs;
  if (!Array.isArray(arcs)) return interior;
  for (const arc of arcs) {
    if (!Array.isArray(arc) || arc.length < 3) continue;
    const start = line.points.findIndex((_, index) => index + arc.length <= line.points.length
      && arc.every(([x, y], offset) => line.points[index + offset][0] === x && line.points[index + offset][1] === y));
    if (start < 0) continue;
    for (let index = start + 1; index < start + arc.length - 1; index++) interior.add(index);
  }
  return interior;
}


export function countHandles(doc: EditorDocument, selection: Selection, detail=8) {
  const owners=culDeSacOwners(doc),seen=new Set<string>();
  let count=0;
  for(const id of touchedLineIds(selection)){
    const line=doc.lines[id];
    if(!line) continue;
    if(owners.has(id)){
      for(const control of localEdgeControls(line,detail)){
        const key=control.point.map(n=>n.toFixed(9)).join(',');
        if(!seen.has(key)){seen.add(key);count++;}
      }
    } else count+=line.points.length-fittedArcInterior(line).size;
  }
  return count;
}
