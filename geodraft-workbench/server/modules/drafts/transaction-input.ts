import type { LngLat } from '../../../src/shared/types/geo.ts';
import { EDITABLE_LAYERS, vertexIdsOf, type DraftDocument, type DraftingObject, type DraftLine } from '../../../shared/draft/draft-document.ts';
import { DraftConflict, type DraftChange, type DraftTransaction, type DraftVertex } from '../../../shared/draft/draft-transactions.ts';

type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value);
/** Ids become object keys, so a name such as __proto__ must not get through. */
const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-z][\w:.-]{0,119}$/i.test(value);
const isPoint = (value: unknown): value is LngLat => Array.isArray(value) && value.length === 2
  && value.every(Number.isFinite) && Math.abs(value[0]) <= 180 && Math.abs(value[1]) <= 90;
const isList = <T>(value: unknown, isItem: (item: unknown) => item is T): value is T[] => Array.isArray(value) && value.every(isItem);
const isProperties = (value: unknown): value is Fields => isFields(value) && !Object.hasOwn(value, '__proto__');
const isVertex = (value: unknown): value is DraftVertex => isFields(value) && isId(value.id) && isPoint(value.point);
const isMove = (value: unknown): value is { id: string; before: LngLat; after: LngLat } =>
  isFields(value) && isId(value.id) && isPoint(value.before) && isPoint(value.after);

const isLine = (value: unknown): value is DraftLine => isFields(value) && isId(value.id)
  && (EDITABLE_LAYERS as readonly unknown[]).includes(value.layer) && typeof value.manual === 'boolean'
  && isList(value.points, isPoint) && isProperties(value.properties)
  && (value.vertexIds === undefined || isList(value.vertexIds, isId));

const isObject = (value: unknown): value is DraftingObject | null => value === null || (isFields(value) && isId(value.id)
  && ['engineering_buildings', 'boundary', 'drafted_dimensions'].includes(value.layer as string)
  && isList(value.points, isPoint) && isProperties(value.properties)
  && (value.removed === undefined || typeof value.removed === 'boolean'));

function isChange(value: unknown): value is DraftChange {
  if (!isFields(value)) return false;
  switch (value.type) {
    case 'MOVE_VERTICES': return isId(value.featureId) && isList(value.vertices, isMove);
    case 'REPLACE_VERTICES': return isId(value.featureId) && (value.afterVertexId === null || isId(value.afterVertexId))
      && isList(value.removed, isVertex) && isList(value.inserted, isVertex);
    case 'SET_PROPERTIES': return isId(value.featureId) && isProperties(value.before) && isProperties(value.after);
    case 'ADD_FEATURE':
    case 'REMOVE_FEATURE': return isLine(value.feature) && (value.afterFeatureId === null || isId(value.afterFeatureId));
    case 'SET_OBJECT': return isId(value.objectId) && isObject(value.before) && isObject(value.after);
    default: return false;
  }
}

const isTransaction = (value: unknown): value is DraftTransaction => isFields(value)
  && typeof value.operationId === 'string' && /^[\w:-]{1,80}$/.test(value.operationId)
  && typeof value.operation === 'string' && /^[\w-]{1,60}$/.test(value.operation)
  && Number.isSafeInteger(value.baseRevision) && (value.baseRevision as number) >= 0
  && (value.tag === undefined || (typeof value.tag === 'string' && value.tag.length <= 200))
  && Array.isArray(value.changes) && value.changes.length > 0 && value.changes.every(isChange);

/** The edits of a save request, or null when any of it is not what the editor sends. */
export function readTransactions(body: unknown): DraftTransaction[] | null {
  const transactions = isFields(body) ? body.transactions : null;
  return isList(transactions, isTransaction) && transactions.length ? transactions : null;
}

/** Refuse edits that leave a line without a length, or with vertices that cannot be told apart. */
export function checkEditedLines(doc: DraftDocument, transactions: readonly DraftTransaction[]) {
  const edited = new Set(transactions.flatMap(({ changes }) => changes.map(change =>
    'featureId' in change ? change.featureId : change.type === 'ADD_FEATURE' ? change.feature.id : '')));
  for (const id of edited) {
    const line = doc.lines[id];
    if (!line) continue;
    const ids = vertexIdsOf(line);
    if (line.points.length < 2 || ids.length !== line.points.length || new Set(ids).size !== ids.length) {
      throw new DraftConflict(`The edit would leave ${id} without a valid path.`);
    }
  }
}
