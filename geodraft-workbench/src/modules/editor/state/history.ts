import { revisionOf, vertexIdsOf, withLayersFrom } from '../../../../shared/draft/draft-document';
import {
  applyTransactions, diffDocuments, invertChanges, type DraftChange, type DraftTransaction,
} from '../../../../shared/draft/draft-transactions';
import { emptySelection, pruneSelection } from '../lib/document-ops';
import type { EditorDocument, Selection, VertexSelection } from '../lib/types';
import type { EditorState } from './editor-reducer';

const HISTORY_LIMIT = 100;

function nextTransaction({ session }: EditorState, doc: EditorDocument, operation: string, changes: DraftChange[], tag?: string): DraftTransaction {
  const baseRevision = revisionOf(doc);
  return { operationId: `${session}:${baseRevision + 1}`, operation, baseRevision, changes, ...(tag && { tag }) };
}

/** Confirm an edit: record what `doc` changes as one undoable step. An edit that changes nothing leaves no step. */
export function commit(state: EditorState, operation: string, doc: EditorDocument, selection = state.selection, tag?: string): EditorState {
  const changes = doc === state.doc ? [] : diffDocuments(state.doc, doc);
  if (!changes.length) return state;
  const edit = nextTransaction(state, state.doc, operation, changes, tag);
  // Applying the record, not the document it came from, keeps this drawing identical to the one the server builds from it.
  const next = applyTransactions(state.doc, [edit]);
  return {
    ...state,
    doc: next,
    past: [...state.past, edit].slice(-HISTORY_LIMIT),
    future: [],
    pending: [...state.pending, edit],
    selection: pruneSelection(next, selection),
    dirty: true,
    cutStart: null,
  };
}

/** The same vertices selected after an undo or redo, which can shift their positions in the line. */
function carrySelection(before: EditorDocument, after: EditorDocument, selection: Selection): Selection {
  const vertices: VertexSelection = {};
  for (const [id, indexes] of Object.entries(selection.vertices)) {
    const [old, line] = [before.lines[id], after.lines[id]];
    if (!old || !line) continue;
    if (old.vertexIds === line.vertexIds) {
      vertices[id] = indexes;
      continue;
    }
    const names = vertexIdsOf(old);
    const positions = new Map(vertexIdsOf(line).map((name, index) => [name, index]));
    const kept = indexes.flatMap(index => positions.get(names[index]) ?? []).sort((a, b) => a - b);
    if (kept.length) vertices[id] = kept;
  }
  return pruneSelection(after, { lineIds: selection.lineIds, vertices });
}

/** Undo and redo are edits too: they get a new revision, so a result worked out on an older one never looks current again. */
function step(state: EditorState, operation: 'undo' | 'redo', changes: DraftChange[], history: Pick<EditorState, 'past' | 'future'>): EditorState {
  const edit = nextTransaction(state, state.doc, operation, changes);
  const doc = applyTransactions(state.doc, [edit]);
  return {
    ...state,
    ...history,
    doc,
    pending: [...state.pending, edit],
    selection: carrySelection(state.doc, doc, state.selection),
    dirty: true,
    cutStart: null,
  };
}

export function undo(state: EditorState): EditorState {
  const last = state.past.at(-1);
  return last ? step(state, 'undo', invertChanges(last.changes), { past: state.past.slice(0, -1), future: [last, ...state.future] }) : state;
}

export function redo(state: EditorState): EditorState {
  const [next, ...rest] = state.future;
  return next ? step(state, 'redo', next.changes, { past: [...state.past, next], future: rest }) : state;
}

/**
 * Make this window's drawing the next edit of a draft that moved on without it. The history goes, because its steps
 * were recorded against lines the saved draft may name differently.
 */
export function rebaseOnto(state: EditorState, operation: string, saved: EditorDocument, mine: EditorDocument): EditorState {
  const edit = nextTransaction(state, saved, operation, diffDocuments(saved, withLayersFrom(mine, saved)));
  const doc = edit.changes.length ? applyTransactions(saved, [edit]) : saved;
  return {
    ...state,
    doc,
    past: [],
    future: [],
    pending: edit.changes.length ? [edit] : [],
    selection: emptySelection(),
    cutStart: null,
  };
}
