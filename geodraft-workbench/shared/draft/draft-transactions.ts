// Confirmed edits as small, reversible records of what changed. See draft-document.ts for the import rules.
import type { LngLat } from '../../src/shared/types/geo.ts';
import { copyLines, revisionOf, vertexIdsOf, type DraftDocument, type DraftingObject, type DraftLine } from './draft-document.ts';

export interface DraftVertex {
  id: string;
  point: LngLat;
}

export type DraftChange =
  | { type: 'MOVE_VERTICES'; featureId: string; vertices: { id: string; before: LngLat; after: LngLat }[] }
  /** Swap a run of vertices for another. It starts after the named vertex, or at the start of the line for null. */
  | { type: 'REPLACE_VERTICES'; featureId: string; afterVertexId: string | null; removed: DraftVertex[]; inserted: DraftVertex[] }
  /** Only the properties that changed. One that is missing on a side did not exist there. */
  | { type: 'SET_PROPERTIES'; featureId: string; before: Record<string, unknown>; after: Record<string, unknown> }
  /** `afterFeatureId` is the line just before it in the drawing order, or null for the first. */
  | { type: 'ADD_FEATURE'; feature: DraftLine; afterFeatureId: string | null }
  | { type: 'REMOVE_FEATURE'; feature: DraftLine; afterFeatureId: string | null }
  /** A building outline, boundary or dimension, whole. Null on the side where it does not exist. */
  | { type: 'SET_OBJECT'; objectId: string; before: DraftingObject | null; after: DraftingObject | null };

type LineChange = Extract<DraftChange, { featureId: string }>;

export interface DraftTransaction {
  operationId: string;
  /** What the engineer did, for example "translate" or "undo". */
  operation: string;
  /** The revision the edit was made on. Applying it gives the next one. */
  baseRevision: number;
  changes: DraftChange[];
  /** The caller's own name for the edit. It stays with the edit through undo and redo. */
  tag?: string;
}

/** The drawing is not in the state a transaction was made on. Nothing was applied. */
export class DraftConflict extends Error {}

const samePoint = (a: LngLat, b: LngLat) => a === b || (a[0] === b[0] && a[1] === b[1]);

/** Equal as JSON would store them: an undefined property counts as missing. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every(key => sameValue(left[key], right[key]));
}

/** The line as a transaction records it. The version belongs to the document, not to the edit. */
function recorded({ version: _version, ...line }: DraftLine): DraftLine {
  return line;
}

/** Everything about a line except the geometry and properties that have changes of their own. */
function kind({ points: _points, properties: _properties, version: _version, vertexIds: _vertexIds, ...rest }: DraftLine) {
  return rest;
}

function vertexChange(before: DraftLine, after: DraftLine, revision: number): DraftChange | null {
  const [from, to] = [before.points, after.points];
  const ids = vertexIdsOf(before);
  if (from.length === to.length) {
    const vertices = ids.flatMap((id, index) => samePoint(from[index], to[index]) ? []
      : [{ id, before: from[index], after: to[index] }]);
    return vertices.length ? { type: 'MOVE_VERTICES', featureId: before.id, vertices } : null;
  }
  const shorter = Math.min(from.length, to.length);
  let start = 0;
  while (start < shorter && samePoint(from[start], to[start])) start++;
  let end = 0;
  while (end < shorter - start && samePoint(from[from.length - 1 - end], to[to.length - 1 - end])) end++;
  return {
    type: 'REPLACE_VERTICES',
    featureId: before.id,
    afterVertexId: start ? ids[start - 1] : null,
    removed: from.slice(start, from.length - end).map((point, index) => ({ id: ids[start + index], point })),
    // The revision is never used twice, so neither is a vertex id.
    inserted: to.slice(start, to.length - end).map((point, index) => ({ id: `r${revision}-${index}`, point })),
  };
}

function propertyChange(before: DraftLine, after: DraftLine): DraftChange | null {
  if (before.properties === after.properties) return null;
  const [old, next]: [Record<string, unknown>, Record<string, unknown>] = [{}, {}];
  for (const key of new Set([...Object.keys(before.properties), ...Object.keys(after.properties)])) {
    if (sameValue(before.properties[key], after.properties[key])) continue;
    if (before.properties[key] !== undefined) old[key] = before.properties[key];
    if (after.properties[key] !== undefined) next[key] = after.properties[key];
  }
  return Object.keys(old).length || Object.keys(next).length
    ? { type: 'SET_PROPERTIES', featureId: before.id, before: old, after: next } : null;
}

function lineChanges(old: DraftLine, line: DraftLine, revision: number): DraftChange[] {
  return [old.points === line.points ? null : vertexChange(old, line, revision), propertyChange(old, line)].filter(change => change !== null);
}

function objectChanges(before: DraftDocument, after: DraftDocument): DraftChange[] {
  if (before.drafting === after.drafting) return [];
  return [...new Set([...Object.keys(before.drafting ?? {}), ...Object.keys(after.drafting ?? {})])].flatMap((objectId): DraftChange[] => {
    const old = before.drafting?.[objectId] ?? null;
    const next = after.drafting?.[objectId] ?? null;
    return sameValue(old, next) ? [] : [{ type: 'SET_OBJECT', objectId, before: old, after: next }];
  });
}

/** What turns one document into the other. Unchanged lines are recognised by identity, so this stays quick on large drawings. */
export function diffDocuments(before: DraftDocument, after: DraftDocument): DraftChange[] {
  const revision = revisionOf(before) + 1;
  const edited = after.order.filter(id => before.lines[id] !== after.lines[id]);
  const stays = (id: string) => !!before.lines[id] && !!after.lines[id]
    && (before.lines[id] === after.lines[id] || sameValue(kind(before.lines[id]), kind(after.lines[id])));
  // Most edits add and remove no line.
  if (before.order === after.order && edited.every(stays)) {
    return [...edited.flatMap(id => lineChanges(before.lines[id], after.lines[id], revision)), ...objectChanges(before, after)];
  }

  const changes: DraftChange[] = [];
  before.order.forEach((id, index) => {
    if (!stays(id)) changes.push({ type: 'REMOVE_FEATURE', feature: recorded(before.lines[id]), afterFeatureId: before.order[index - 1] ?? null });
  });
  after.order.forEach((id, index) => {
    const line = after.lines[id];
    if (stays(id)) {
      if (before.lines[id] !== line) changes.push(...lineChanges(before.lines[id], line, revision));
      return;
    }
    // A line made from another one may still carry its vertex names. A new line starts with its own.
    const { vertexIds: _vertexIds, ...feature } = recorded(line);
    changes.push({ type: 'ADD_FEATURE', feature, afterFeatureId: after.order[index - 1] ?? null });
  });
  return [...changes, ...objectChanges(before, after)];
}

/** The changes that take a document back. */
export function invertChanges(changes: readonly DraftChange[]): DraftChange[] {
  return [...changes].reverse().map((change): DraftChange => {
    switch (change.type) {
      case 'MOVE_VERTICES':
        return { ...change, vertices: change.vertices.map(({ id, before, after }) => ({ id, before: after, after: before })) };
      case 'REPLACE_VERTICES': return { ...change, removed: change.inserted, inserted: change.removed };
      case 'SET_PROPERTIES': return { ...change, before: change.after, after: change.before };
      case 'SET_OBJECT': return { ...change, before: change.after, after: change.before };
      case 'ADD_FEATURE': return { ...change, type: 'REMOVE_FEATURE' };
      case 'REMOVE_FEATURE': return { ...change, type: 'ADD_FEATURE' };
    }
  });
}

function changedLine(line: DraftLine, change: LineChange): DraftLine {
  const ids = vertexIdsOf(line);
  switch (change.type) {
    case 'MOVE_VERTICES': {
      const at = new Map(ids.map((id, index) => [id, index]));
      const points = [...line.points];
      for (const { id, before, after } of change.vertices) {
        const index = at.get(id);
        if (index === undefined || !samePoint(points[index], before)) throw new DraftConflict(`Vertex ${id} of ${line.id} is not where the edit found it.`);
        points[index] = after;
      }
      return { ...line, points };
    }
    case 'REPLACE_VERTICES': {
      const { afterVertexId, removed, inserted } = change;
      const start = afterVertexId === null ? 0 : ids.indexOf(afterVertexId) + 1;
      if ((afterVertexId !== null && !start)
        || removed.some(({ id, point }, index) => ids[start + index] !== id || !samePoint(line.points[start + index], point))) {
        throw new DraftConflict(`The vertices of ${line.id} are not the ones the edit replaced.`);
      }
      const end = start + removed.length;
      return {
        ...line,
        points: [...line.points.slice(0, start), ...inserted.map(vertex => vertex.point), ...line.points.slice(end)],
        vertexIds: [...ids.slice(0, start), ...inserted.map(vertex => vertex.id), ...ids.slice(end)],
      };
    }
    case 'SET_PROPERTIES': {
      const properties = { ...line.properties };
      for (const key of new Set([...Object.keys(change.before), ...Object.keys(change.after)])) {
        if (!sameValue(properties[key], change.before[key])) throw new DraftConflict(`The property ${key} of ${line.id} has changed.`);
        if (Object.hasOwn(change.after, key)) properties[key] = change.after[key];
        else delete properties[key];
      }
      return { ...line, properties };
    }
  }
}

/** The order with lines taken out and others put back after the line they followed. */
function reordered(order: readonly string[], removed: ReadonlySet<string>, added: ReadonlyMap<string | null, string[]>): string[] {
  const result: string[] = [];
  const placed = new Set<string>();
  const follow = (anchor: string | null) => {
    const waiting = [...(added.get(anchor) ?? [])].reverse();
    for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
      result.push(id);
      placed.add(id);
      waiting.push(...[...(added.get(id) ?? [])].reverse());
    }
  };
  follow(null);
  for (const id of order) {
    if (removed.has(id)) continue;
    result.push(id);
    follow(id);
  }
  // The line it followed is not in this document, for example because its layer is not loaded.
  for (const ids of added.values()) for (const id of ids) if (!placed.has(id)) result.push(id);
  return result;
}

/**
 * Apply confirmed edits in order. Each must have been made on the state it meets: the revision and every previous value
 * are checked, and any mismatch throws DraftConflict, leaving the given document as it was.
 */
export function applyTransactions(doc: DraftDocument, transactions: readonly DraftTransaction[]): DraftDocument {
  const lines = copyLines(doc.lines);
  let { order, nextId, drafting } = doc;
  let revision = revisionOf(doc);
  for (const { baseRevision, changes } of transactions) {
    if (baseRevision !== revision) throw new DraftConflict(`The edit was made on revision ${baseRevision}, but the drawing is at ${revision}.`);
    revision++;
    const removed = new Set<string>();
    const added = new Map<string | null, string[]>();
    for (const change of changes) {
      if (change.type === 'ADD_FEATURE') {
        const { feature, afterFeatureId } = change;
        if (Object.hasOwn(lines, feature.id)) throw new DraftConflict(`The line ${feature.id} already exists.`);
        lines[feature.id] = { ...feature, version: revision };
        added.set(afterFeatureId, [...(added.get(afterFeatureId) ?? []), feature.id]);
        nextId = Math.max(nextId, Number(/^l(\d+)$/.exec(feature.id)?.[1] ?? 0) + 1);
      } else if (change.type === 'REMOVE_FEATURE') {
        const { id } = change.feature;
        if (!Object.hasOwn(lines, id)) throw new DraftConflict(`The line ${id} no longer exists.`);
        const { vertexIds: _now, ...current } = recorded(lines[id]);
        const { vertexIds: _then, ...expected } = recorded(change.feature);
        if (!sameValue(current, expected)) throw new DraftConflict(`The line ${id} has changed.`);
        delete lines[id];
        removed.add(id);
      } else if (change.type === 'SET_OBJECT') {
        const { objectId, before, after } = change;
        if (!sameValue(drafting?.[objectId] ?? null, before)) throw new DraftConflict(`The object ${objectId} has changed.`);
        const { [objectId]: _replaced, ...others } = drafting ?? {};
        drafting = after ? { ...others, [objectId]: after } : others;
      } else {
        const id = change.featureId;
        if (!Object.hasOwn(lines, id)) throw new DraftConflict(`The line ${id} no longer exists.`);
        lines[id] = { ...changedLine(lines[id], change), version: revision };
      }
    }
    if (removed.size || added.size) order = reordered(order, removed, added);
  }
  return { ...doc, lines, order, nextId, revision, ...(drafting && { drafting }) };
}
