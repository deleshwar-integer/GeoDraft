import type { DraftTransaction } from '../../../../shared/draft/draft-transactions';
import type { EditorDocument } from './types';

export interface StoredDraft {
  /** Null when the drawing holds no edits, because the last one put the engine's lines back. */
  savedAt: string | null;
  doc: EditorDocument;
}

/** Confirmed edits that an editing session in this browser has not got onto the server. */
export interface UnsentEdits {
  key: string;
  runId: string;
  transactions: DraftTransaction[];
}

const UNSENT = 'geodraft:unsent:';
/** Whose edits these are. Several people can use one browser, and nobody may save the edits of another. */
let person = '';
export const keepUnsentFor = (userId: string) => { person = userId; };
const prefix = () => person ? `geodraft:unsent@${person}:` : UNSENT;
const unsentKey = (runId: string, session: string) => `${prefix()}${runId}:${session}`;

/** Keep a session's unsent edits until the server has them. Returns false when the browser refuses, for example when storage is full. */
export function keepUnsent(runId: string, session: string, transactions: DraftTransaction[]): boolean {
  try {
    const key = unsentKey(runId, session);
    if (transactions.length) localStorage.setItem(key, JSON.stringify(transactions));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return !transactions.length;
  }
}

/** This person's unsent edits of every session, whichever run they belong to, and those from before there was a login. */
export function readUnsent(): UnsentEdits[] {
  try {
    return Object.keys(localStorage).flatMap(key => {
      const start = [prefix(), UNSENT].find(text => key.startsWith(text));
      if (!start) return [];
      const transactions: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
      return Array.isArray(transactions) && transactions.length
        ? [{ key, runId: key.slice(start.length).split(':')[0], transactions }] : [];
    });
  } catch {
    return [];
  }
}

export function forgetUnsent(key: string) {
  localStorage.removeItem(key);
}

// Before drafts were saved on the server, the browser kept the whole edited drawing under this key.
const wholeDraftKey = (runId: string) => `geodraft:draft:${runId}`;

function isDraft(value: unknown): value is StoredDraft {
  const draft = value as StoredDraft | null;
  return !!draft && typeof draft.savedAt === 'string' && !!draft.doc
    && typeof draft.doc.nextId === 'number' && Array.isArray(draft.doc.order)
    && Array.isArray(draft.doc.layers) && typeof draft.doc.lines === 'object';
}

export function readWholeDraft(runId: string): StoredDraft | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(wholeDraftKey(runId)) ?? 'null');
    return isDraft(value) ? value : null;
  } catch {
    return null;
  }
}

export function clearWholeDraft(runId: string) {
  try {
    localStorage.removeItem(wholeDraftKey(runId));
  } catch {
    // Storage can be unavailable. There is nothing to clear then.
  }
}
