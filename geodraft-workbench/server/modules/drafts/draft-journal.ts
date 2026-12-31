import { resolve } from 'node:path';
import type { DraftDocument } from '../../../shared/draft/draft-document.ts';
import type { DraftTransaction } from '../../../shared/draft/draft-transactions.ts';

export interface JournalEntry {
  savedAt: string;
  transaction: DraftTransaction;
}

/** A draft as a file: the drawing it started from on the first line, then one edit per line. */
export interface Journal {
  base: DraftDocument;
  entries: JournalEntry[];
}

export const journalPath = (directory: string, runId: string) => resolve(directory, `${runId}.jsonl`);

/** The part of a journal that was written completely. A write that was cut short was never acknowledged. */
export const completeLines = (text: string) => text.slice(0, text.lastIndexOf('\n') + 1);

export function parseJournal(text: string): Journal | null {
  const [first, ...rest] = completeLines(text).split('\n').filter(Boolean);
  return first ? { base: JSON.parse(first).base, entries: rest.map(line => JSON.parse(line)) } : null;
}

export const journalText = ({ base, entries }: Journal) =>
  [{ base }, ...entries].map(record => JSON.stringify(record) + '\n').join('');
