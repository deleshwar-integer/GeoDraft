import { revisionOf } from '../../../../shared/draft/draft-document';
import type { EditorDocument } from './types';

/** What a slow operation, such as a Python or worker calculation, started from. */
export interface ResultBasis {
  operationId: string;
  revision: number;
  /** The version of every line the result depends on. Null when it depends on the whole drawing. */
  versions: Readonly<Record<string, number>> | null;
}

export type ResultCheck =
  | { status: 'CURRENT' }
  | { status: 'CONFLICT'; reason: string; featureIds: string[] };

/** Note the drawing as it is when an operation starts. Name every line the result will depend on, neighbours included. */
export function basisOf(doc: EditorDocument, operationId: string, featureIds?: Iterable<string>): ResultBasis {
  return {
    operationId,
    revision: revisionOf(doc),
    versions: featureIds ? Object.fromEntries(Array.from(featureIds, id => [id, doc.lines[id]?.version ?? 0])) : null,
  };
}

/**
 * Whether a result may still be used. Versions never go back, not even on undo, so an equal version means the same line.
 * `editing` names the lines being dragged right now: their change has no version yet, but the result does not know of it.
 * This protects the drawing on screen. The server checks every edit once more against the saved one.
 */
export function checkResult(basis: ResultBasis, doc: EditorDocument, editing: ReadonlySet<string> = new Set()): ResultCheck {
  const { versions, revision } = basis;
  const featureIds = versions
    ? Object.keys(versions).filter(id => !doc.lines[id] || (doc.lines[id].version ?? 0) !== versions[id] || editing.has(id))
    : [...doc.order.filter(id => (doc.lines[id].version ?? 0) > revision), ...editing];
  return featureIds.length || (!versions && revisionOf(doc) !== revision)
    ? { status: 'CONFLICT', reason: 'Geometry changed during processing', featureIds } : { status: 'CURRENT' };
}
