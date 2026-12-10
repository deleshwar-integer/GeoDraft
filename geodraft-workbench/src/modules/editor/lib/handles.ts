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

export function countHandles(doc: EditorDocument, selection: Selection) {
  return touchedLineIds(selection).reduce((total, id) => {
    const line = doc.lines[id];
    return line ? total + line.points.length - fittedArcInterior(line).size : total;
  }, 0);
}
