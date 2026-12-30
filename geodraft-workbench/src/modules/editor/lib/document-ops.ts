import { changeSavedCurve, savedCurves } from './saved-curves';
import { copyLines } from '../../../../shared/draft/draft-document';
import type { LngLat } from '../../../shared/types/geo';
import type { EditableLayerId, EditorDocument, EditorLine, Selection, VertexSelection } from './types';

export const emptyDocument = (nextId = 1): EditorDocument => ({ lines: {}, order: [], layers: [], nextId });
export const emptySelection = (): Selection => ({ lineIds: [], vertices: {} });

function allocateId(doc: EditorDocument): [string, EditorDocument] {
  return [`l${doc.nextId}`, { ...doc, nextId: doc.nextId + 1 }];
}

/** Replace every line of a layer, or load it for the first time. Lines without an id get one. */
export function setLayerLines(
  doc: EditorDocument,
  layer: EditableLayerId,
  lines: ReadonlyArray<Omit<EditorLine, 'id'> & { id?: string }>,
): EditorDocument {
  let next = doc;
  const kept = doc.order.filter(id => doc.lines[id].layer !== layer);
  const lineMap = Object.fromEntries(kept.map(id => [id, doc.lines[id]]));
  const order = [...kept];
  for (const line of lines) {
    let id = line.id;
    if (!id) [id, next] = allocateId(next);
    lineMap[id] = { ...line, id };
    order.push(id);
  }
  return { ...next, lines: lineMap, order, layers: next.layers.includes(layer) ? next.layers : [...next.layers, layer] };
}

export function addLine(doc: EditorDocument, line: Omit<EditorLine, 'id'>): { doc: EditorDocument; id: string } {
  const [id, next] = allocateId(doc);
  return {
    id,
    doc: {
      ...next,
      lines: { ...next.lines, [id]: { ...line, id } },
      order: [...next.order, id],
    },
  };
}

export function removeLines(doc: EditorDocument, ids: readonly string[]): EditorDocument {
  const gone = new Set(ids.filter(id => id in doc.lines));
  if (!gone.size) return doc;
  const lines = copyLines(doc.lines);
  gone.forEach(id => delete lines[id]);
  return { ...doc, lines, order: doc.order.filter(id => !gone.has(id)) };
}

function withPoints(doc: EditorDocument, id: string, points: LngLat[]): EditorDocument {
  const lines = copyLines(doc.lines);
  lines[id] = { ...lines[id], points };
  return { ...doc, lines };
}

/** Move the listed vertices by the same offset in degrees. */
export function translateVertices(doc: EditorDocument, vertices: VertexSelection, dLng: number, dLat: number,
  anchor?: { lineId: string; index: number; point: LngLat }): EditorDocument {
  const lines = copyLines(doc.lines);
  let moved = false;
  for (const [id, indexes] of Object.entries(vertices)) {
    const line = lines[id];
    if (!line) continue;
    const moving = new Set(indexes);
    const points = line.points.map((point, index): LngLat =>
      moving.has(index) ? [point[0] + dLng, point[1] + dLat] : point);
    if (anchor?.lineId === id && moving.has(anchor.index)) points[anchor.index] = anchor.point;
    lines[id] = { ...line, points };
    moved = true;
  }
  if (!moved) return doc;
  let next = { ...doc, lines };
  // Stretching a shared straight-edge endpoint must not tear it away from a saved curve. Few lines have one, so they are
  // picked out once: looking through the whole drawing for every moved endpoint takes seconds when many lines move.
  const curved = doc.order.filter(id => Array.isArray(doc.lines[id].properties.corner_fit_arcs));
  for (const [id, indexes] of Object.entries(vertices)) {
    const original = doc.lines[id];
    if (!original) continue;
    for (const vertex of indexes) {
      if (vertex !== 0 && vertex !== original.points.length - 1) continue;
      const from = original.points[vertex], target = lines[id].points[vertex];
      for (const otherId of curved) {
        if (otherId === id || vertices[otherId]?.length || doc.lines[otherId].layer !== original.layer) continue;
        for (const curve of savedCurves(next.lines[otherId])) {
          for (const endpoint of ['start', 'end'] as const) {
            const p = endpoint === 'start' ? curve.points[0] : curve.points.at(-1)!;
            if (p[0] === from[0] && p[1] === from[1] && (target[0] !== from[0] || target[1] !== from[1])) {
              const changed = changeSavedCurve(next, otherId, curve.slot, { endpoint, point: target });
              if (changed === next) return doc; // Reject a collapsed join rather than leave a gap.
              next = changed;
            }
          }
        }
      }
    }
  }
  return next;
}

/** Insert a vertex after `after`, so the new vertex has index `after + 1`. */
export function insertVertex(doc: EditorDocument, id: string, after: number, point: LngLat): EditorDocument {
  const line = doc.lines[id];
  if (!line || after < 0 || after >= line.points.length - 1) return doc;
  return withPoints(doc, id, [...line.points.slice(0, after + 1), point, ...line.points.slice(after + 1)]);
}

/** Remove vertices. A line left with fewer than two vertices is removed whole. */
export function deleteVertices(doc: EditorDocument, vertices: VertexSelection): EditorDocument {
  const lines = copyLines(doc.lines);
  const emptied: string[] = [];
  for (const [id, indexes] of Object.entries(vertices)) {
    const line = lines[id];
    if (!line) continue;
    const gone = new Set(indexes);
    const points = line.points.filter((_, index) => !gone.has(index));
    if (points.length < 2) emptied.push(id);
    else lines[id] = { ...line, points };
  }
  return removeLines({ ...doc, lines }, emptied);
}

export interface CutPoint {
  segment: number;
  fraction: number;
}

/** Remove the interval between two positions along one path. */
export function cutBetweenPoints(doc: EditorDocument, id: string, first: CutPoint, second: CutPoint): EditorDocument {
  const line = doc.lines[id];
  if (!line) return doc;
  const [start, end] = [first, second].sort((a, b) => a.segment + a.fraction - b.segment - b.fraction);
  if (end.segment + end.fraction - start.segment - start.fraction < 1e-9) return doc;

  const pointAt = ({ segment, fraction }: CutPoint): LngLat => {
    const [a, b] = line.points.slice(segment, segment + 2);
    if (fraction === 0) return a;
    if (fraction === 1) return b;
    return [a[0] + fraction * (b[0] - a[0]), a[1] + fraction * (b[1] - a[1])];
  };
  const left = [...line.points.slice(0, start.segment + Number(start.fraction > 0)), pointAt(start)];
  const right = [pointAt(end), ...line.points.slice(end.segment + (end.fraction === 1 ? 2 : 1))];
  return keepCutParts(doc, line, left, right);
}

/**
 * Cut the line between vertices `segment` and `segment + 1`. The first part keeps the id and the
 * second part becomes a new line. A part with a single vertex is dropped.
 */
export function splitAtSegment(doc: EditorDocument, id: string, segment: number): EditorDocument {
  const line = doc.lines[id];
  if (!line || segment < 0 || segment >= line.points.length - 1) return doc;
  const left = line.points.slice(0, segment + 1);
  const right = line.points.slice(segment + 1);
  return keepCutParts(doc, line, left, right);
}

function keepCutParts(doc: EditorDocument, line: EditorLine, left: LngLat[], right: LngLat[]): EditorDocument {
  const { id } = line;
  if (left.length < 2 && right.length < 2) return removeLines(doc, [id]);
  if (right.length < 2) return withPoints(doc, id, left);
  if (left.length < 2) return withPoints(doc, id, right);
  const [newId, next] = allocateId(doc);
  const lines = { ...next.lines, [id]: { ...line, points: left }, [newId]: { ...line, id: newId, points: right } };
  const at = next.order.indexOf(id);
  return { ...next, lines, order: [...next.order.slice(0, at + 1), newId, ...next.order.slice(at + 1)] };
}

export function setLinePoints(doc: EditorDocument, id: string, points: LngLat[]): EditorDocument {
  return doc.lines[id] ? withPoints(doc, id, points) : doc;
}

/** Selection limited to lines and vertices that still exist, for use after undo, redo or a structural edit. */
export function pruneSelection(doc: EditorDocument, selection: Selection): Selection {
  const lineIds = selection.lineIds.filter(id => id in doc.lines);
  const vertices: VertexSelection = {};
  for (const [id, indexes] of Object.entries(selection.vertices)) {
    const line = doc.lines[id];
    const valid = line ? indexes.filter(index => index < line.points.length) : [];
    if (valid.length) vertices[id] = valid;
  }
  return { lineIds, vertices };
}

/** Lines whose handles are shown: selected lines and lines that have selected vertices. */
export function touchedLineIds(selection: Selection): string[] {
  return [...new Set([...selection.lineIds, ...Object.keys(selection.vertices)])];
}

export function countSelectedVertices(selection: Selection) {
  return Object.values(selection.vertices).reduce((total, indexes) => total + indexes.length, 0);
}

export function toggleVertex(vertices: VertexSelection, id: string, index: number): VertexSelection {
  const current = vertices[id] ?? [];
  const next = current.includes(index) ? current.filter(item => item !== index) : [...current, index].sort((a, b) => a - b);
  const { [id]: _removed, ...rest } = vertices;
  return next.length ? { ...rest, [id]: next } : rest;
}

export function mergeVertices(a: VertexSelection, b: VertexSelection): VertexSelection {
  const merged: VertexSelection = { ...a };
  for (const [id, indexes] of Object.entries(b)) {
    merged[id] = [...new Set([...(merged[id] ?? []), ...indexes])].sort((x, y) => x - y);
  }
  return merged;
}
