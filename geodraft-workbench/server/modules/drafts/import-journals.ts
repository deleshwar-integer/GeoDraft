import { isDeepStrictEqual } from 'node:util';
import { readdir, readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { inTransaction, isConnectionError } from '../../database/database.ts';
import { revisionOf } from '../../../shared/draft/draft-document.ts';
import { applyTransactions } from '../../../shared/draft/draft-transactions.ts';
import { isRunId } from '../runs/run-contracts.ts';
import { journalPath, parseJournal, type Journal } from './draft-journal.ts';
import { addRun, personalProject } from '../projects/project-store.ts';
import { addBase, addEdits, readJournal } from './postgres-draft-store.ts';

const drawingOf = ({ base, entries }: Journal) => applyTransactions(base, entries.map(({ transaction }) => transaction));

interface ImportLog {
  info(details: object, message: string): void;
  error(details: object, message: string): void;
}

/**
 * Copy drafts from before the database into it. A drawing that is in the database already is left alone, and the files
 * are only read. They go to the given owner. A draft that cannot be copied is added to `notCopied` and does not hold up the others.
 */
export async function importJournals(client: PoolClient, directory: string, ownerId: string, notCopied: Set<string>, log: ImportLog) {
  const names = await readdir(directory).catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  });
  notCopied.clear();
  for (const name of names) {
    const runId = name.replace(/\.jsonl$/, '');
    if (runId === name || !isRunId(runId)) continue;
    if ((await client.query('SELECT 1 FROM drawing_bases WHERE drawing_id = $1', [runId])).rows.length) continue;
    try {
      const journal = parseJournal(await readFile(journalPath(directory, runId), 'utf-8'));
      if (!journal) continue;
      const drawing = drawingOf(journal);
      await inTransaction(client, async () => {
        await addRun(client, {
          id: runId, projectId: await personalProject(client, ownerId), createdBy: null, status: 'success',
          createdAt: new Date(journal.entries[0]?.savedAt ?? Date.now()),
        });
        await addBase(client, runId, journal.base);
        await client.query('UPDATE drawings SET revision = $2 WHERE id = $1', [runId, revisionOf(journal.base)]);
        await addEdits(client, runId, journal.entries);
        const copy = await readJournal(client, runId, revisionOf(drawing));
        if (!copy || !isDeepStrictEqual(copy, journal) || !isDeepStrictEqual(drawingOf(copy), drawing)) {
          throw new Error('The copy differs from the file.');
        }
      });
      log.info({ runId, edits: journal.entries.length }, 'Copied a saved draft into the database');
    } catch (error) {
      if (isConnectionError(error)) throw error;
      notCopied.add(runId);
      log.error({ err: error, runId }, 'Could not copy a saved draft into the database');
    }
  }
}
