import type { EditorDocument } from './types';

export interface StoredDraft {
  savedAt: string;
  doc: EditorDocument;
}

const key = (runId: string) => `geodraft:draft:${runId}`;

function isDraft(value: unknown): value is StoredDraft {
  const draft = value as StoredDraft | null;
  return !!draft && typeof draft.savedAt === 'string' && !!draft.doc
    && typeof draft.doc.nextId === 'number' && Array.isArray(draft.doc.order)
    && Array.isArray(draft.doc.layers) && typeof draft.doc.lines === 'object';
}

/** The unexported edits this browser kept for a run, if any. */
export function readDraft(runId: string): StoredDraft | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key(runId)) ?? 'null');
    return isDraft(value) ? value : null;
  } catch {
    return null;
  }
}

/** Keep the edits in this browser. Returns false when the browser refuses, for example when storage is full. */
export function writeDraft(runId: string, doc: EditorDocument): boolean {
  try {
    localStorage.setItem(key(runId), JSON.stringify({ savedAt: new Date().toISOString(), doc }));
    return true;
  } catch {
    return false;
  }
}

export function clearDraft(runId: string) {
  try {
    localStorage.removeItem(key(runId));
  } catch {
    // Storage can be unavailable. There is nothing to clear then.
  }
}
