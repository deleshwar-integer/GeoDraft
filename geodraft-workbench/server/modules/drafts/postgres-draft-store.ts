import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Database } from '../../database/database.ts';
import { revisionOf, type DraftDocument } from '../../../shared/draft/draft-document.ts';
import { applyTransactions, DraftConflict, type DraftTransaction } from '../../../shared/draft/draft-transactions.ts';
import type { RunArtifactStore } from '../runs/run-contracts.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';
import type { DraftStore } from './draft-contracts.ts';
import type { Journal, JournalEntry } from './draft-journal.ts';
import { takeLock } from './editing-store.ts';
import { extractedLines } from './extracted-lines.ts';
import { checkEditedLines } from './transaction-input.ts';

/** Drawings kept in memory, so that saving an edit does not read all earlier ones again. */
const OPEN_DRAWINGS = 4;

interface LastEdit {
  operationId: string;
  operation: string;
  savedAt: string;
}

interface OpenDrawing {
  document: DraftDocument;
  /** Null before the first edit. */
  last: LastEdit | null;
}

interface EditRow {
  revision: number;
  operation_id: string;
  operation: string;
  tag: string | null;
  changes: DraftTransaction['changes'];
  saved_at: Date;
}

const entryOf = (row: EditRow): JournalEntry => ({
  savedAt: row.saved_at.toISOString(),
  transaction: {
    operationId: row.operation_id, operation: row.operation, baseRevision: row.revision - 1, changes: row.changes,
    ...(row.tag !== null && { tag: row.tag }),
  },
});

const lastOf = (entries: readonly JournalEntry[]): LastEdit | null => {
  const last = entries.at(-1);
  return last ? { operationId: last.transaction.operationId, operation: last.transaction.operation, savedAt: last.savedAt } : null;
};

/**
 * Drawings in PostgreSQL. The row of a drawing is locked while an edit is checked and saved, so of two edits made on
 * the same revision only one gets through, whichever server they reach.
 */
export class PostgresDraftStore implements DraftStore {
  private readonly database: Database;
  private readonly artifacts: RunArtifactStore;
  private readonly notCopied: ReadonlySet<string>;
  private readonly open = new Map<string, OpenDrawing>();

  /** `notCopied` names drafts that exist as a file only. Opening one here would hide it behind a new, empty draft. */
  constructor(database: Database, artifacts: RunArtifactStore, notCopied: ReadonlySet<string> = new Set()) {
    this.notCopied = notCopied;
    this.database = database;
    this.artifacts = artifacts;
  }

  async read(id: string, revision?: number) {
    return this.database.use(async client => {
      this.refuseNotCopied(id);
      if (revision !== undefined) return this.readRevision(client, id, revision);
      const drawing = await this.saved(client, id);
      return {
        revision: drawing ? revisionOf(drawing.document) : 0,
        savedAt: drawing?.last?.savedAt ?? null,
        reverted: drawing?.last?.operation === 'revert',
        document: drawing?.document ?? null,
      };
    });
  }

  async save(id: string, transactions: DraftTransaction[], userId: string | null = null) {
    try {
      const result = await this.database.transaction(async client => {
        this.refuseNotCopied(id);
        const drawing = await this.locked(client, id);
        if (!drawing) return null;
        const editor = userId && await takeLock(client, id, userId);
        if (editor) throw new Refusal(423, `${editor.name} is editing this drawing.`);
        const operationIds = transactions.map(({ operationId }) => operationId);
        const known = await client.query<{ operation_id: string }>(
          'SELECT operation_id FROM drawing_edits WHERE drawing_id = $1 AND operation_id = ANY($2)', [id, operationIds]);
        const acknowledged = new Set(known.rows.map(row => row.operation_id));
        const fresh = transactions.filter(({ operationId }) => !acknowledged.has(operationId));
        const answer = (current: OpenDrawing) => ({
          revision: revisionOf(current.document),
          savedAt: current.last?.savedAt ?? null,
          acknowledged: operationIds.filter(operationId => acknowledged.has(operationId)),
        });
        if (!fresh.length) return { drawing, reply: answer(drawing) };

        let document: DraftDocument;
        try {
          document = applyTransactions(drawing.document, fresh);
          checkEditedLines(document, fresh);
        } catch (error) {
          if (error instanceof DraftConflict) throw new Refused({ ...answer(drawing), conflict: error.message });
          throw error;
        }
        const savedAt = new Date().toISOString();
        const entries = fresh.map(transaction => ({ savedAt, transaction }));
        await addEdits(client, id, entries, userId);
        const saved = { document, last: lastOf(entries) };
        fresh.forEach(({ operationId }) => acknowledged.add(operationId));
        return { drawing: saved, reply: answer(saved) };
      });
      // Only now is it certain that the edits are in the database.
      if (result) this.remember(id, result.drawing);
      return result?.reply ?? null;
    } catch (error) {
      if (error instanceof Refused) return error.reply;
      throw error;
    }
  }

  /** Make a drawing of its own from the saved state of this one, with all its edits, checkpoints, sections and references, so that they can still be taken back there. Notes stay with the original. Returns its id. */
  async copy(id: string, name: string, userId: string): Promise<string> {
    return this.database.transaction(async client => {
      this.refuseNotCopied(id);
      const copy = randomBytes(16).toString('hex');
      // Locked, so that an edit saved at this moment is in the copy as a whole or not at all.
      const { rows: [{ project_id: projectId }] } = await client.query<{ project_id: string }>('SELECT project_id FROM drawings WHERE id = $1 FOR UPDATE', [id]);
      await client.query(`INSERT INTO drawings (id, project_id, run_id, name, revision, copied_from)
        SELECT $2, project_id, run_id, $3, revision, id FROM drawings WHERE id = $1`, [id, copy, name]);
      await client.query('INSERT INTO drawing_bases (drawing_id, revision, document) SELECT $2, revision, document FROM drawing_bases WHERE drawing_id = $1', [id, copy]);
      await client.query(`INSERT INTO drawing_edits (drawing_id, revision, operation_id, operation, tag, changes, saved_at, user_id)
        SELECT $2, revision, operation_id, operation, tag, changes, saved_at, user_id FROM drawing_edits WHERE drawing_id = $1`, [id, copy]);
      await client.query(`INSERT INTO checkpoints (drawing_id, revision, name, comment, kind, document, sections, user_id, created_at)
        SELECT $2, revision, name, comment, kind, document, sections, user_id, created_at FROM checkpoints WHERE drawing_id = $1`, [id, copy]);
      await client.query(`INSERT INTO sections (drawing_id, id, number, name, area, color, status, responsible_id, notes, created_at, updated_at)
        SELECT $2, id, number, name, area, color, status, responsible_id, notes, created_at, updated_at FROM sections WHERE drawing_id = $1`, [id, copy]);
      await client.query(`INSERT INTO drawing_references (drawing_id, referenced_id, checkpoint_id, visible, user_id, created_at)
        SELECT $2, referenced_id, checkpoint_id, visible, user_id, created_at FROM drawing_references WHERE drawing_id = $1`, [id, copy]);
      await client.query(`INSERT INTO workspace_states (user_id, drawing_id, view) SELECT user_id, $2, view FROM workspace_states
        WHERE drawing_id = $1 AND user_id = $3`, [id, copy, userId]);
      await record(client, { userId, action: 'drawing-copied', projectId, drawingId: copy, details: { from: id, name } });
      return copy;
    });
  }

  /** The drawing as it is saved, locked until the transaction ends. Null when there is nothing to edit in it. */
  async lock(client: PoolClient, id: string): Promise<OpenDrawing & { projectId: string } | null> {
    this.refuseNotCopied(id);
    const { rows: [row] } = await client.query<{ run_id: string; project_id: string }>('SELECT run_id, project_id FROM drawings WHERE id = $1 FOR UPDATE', [id]);
    if (!row) return null;
    const saved = await this.saved(client, id);
    if (saved) return { ...saved, projectId: row.project_id };
    const document = await extractedLines(this.artifacts, row.run_id);
    return document && { document, last: null, projectId: row.project_id };
  }

  /** The drawing, locked until the transaction ends. What it starts from is kept with its first edit. */
  private async locked(client: PoolClient, id: string): Promise<OpenDrawing | null> {
    const { rows: [row] } = await client.query<{ run_id: string }>('SELECT run_id FROM drawings WHERE id = $1 FOR UPDATE', [id]);
    if (!row) return null;
    const saved = await this.saved(client, id);
    if (saved) return saved;
    const document = await extractedLines(this.artifacts, row.run_id);
    if (!document) return null;
    await addBase(client, id, document);
    return { document, last: null };
  }

  /** The drawing as it was last saved, or null when it is still the engine's lines. */
  private async saved(client: PoolClient, id: string): Promise<OpenDrawing | null> {
    const { rows: [row] } = await client.query<{ revision: number; operation_id: string | null }>(`
      SELECT drawings.revision, drawing_edits.operation_id FROM drawings
      LEFT JOIN drawing_edits ON drawing_edits.drawing_id = drawings.id AND drawing_edits.revision = drawings.revision
      WHERE drawings.id = $1`, [id]);
    if (!row) return null;
    const open = this.open.get(id);
    if (open && revisionOf(open.document) === row.revision && open.last?.operationId === (row.operation_id ?? undefined)) {
      this.remember(id, open);
      return open;
    }
    const journal = await readJournal(client, id, row.revision);
    if (!journal) return null;
    const drawing = {
      document: applyTransactions(journal.base, journal.entries.map(({ transaction }) => transaction)),
      last: lastOf(journal.entries),
    };
    this.remember(id, drawing);
    return drawing;
  }

  /** The drawing as it was at a revision, or null when it never had it. */
  async readRevision(client: PoolClient, id: string, revision: number) {
    const { rows: [row] } = await client.query<{ run_id: string }>('SELECT run_id FROM drawings WHERE id = $1', [id]);
    if (!row) return null;
    const journal = await readJournal(client, id, revision);
    const base = journal?.base ?? await extractedLines(this.artifacts, row.run_id);
    const entries = journal?.entries ?? [];
    if (!base || revisionOf(base) + entries.length !== revision) return null;
    const last = lastOf(entries);
    return {
      revision,
      savedAt: last?.savedAt ?? null,
      reverted: last?.operation === 'revert',
      document: applyTransactions(base, entries.map(({ transaction }) => transaction)),
    };
  }

  private refuseNotCopied(id: string) {
    if (this.notCopied.has(id)) throw new Error('The saved edits of this drawing could not be moved into the database. They are still in its file. See the server log.');
  }

  private remember(id: string, drawing: OpenDrawing) {
    this.open.delete(id);
    this.open.set(id, drawing);
    const [oldest] = this.open.keys();
    if (this.open.size > OPEN_DRAWINGS) this.open.delete(oldest);
  }
}

/** Thrown inside the transaction, so that nothing of a refused request stays behind. */
class Refused extends Error {
  readonly reply: { revision: number; savedAt: string | null; acknowledged: string[]; conflict: string };

  constructor(reply: Refused['reply']) {
    super(reply.conflict);
    this.reply = reply;
  }
}

/** What a drawing started from and its edits up to a revision, or null when it has no edits. */
export async function readJournal(client: PoolClient, id: string, revision: number): Promise<Journal | null> {
  const base = await client.query<{ document: DraftDocument }>('SELECT document FROM drawing_bases WHERE drawing_id = $1', [id]);
  if (!base.rows.length) return null;
  const edits = await client.query<EditRow>(`
    SELECT revision, operation_id, operation, tag, changes, saved_at FROM drawing_edits
    WHERE drawing_id = $1 AND revision <= $2 ORDER BY revision`, [id, revision]);
  return { base: base.rows[0].document, entries: edits.rows.map(entryOf) };
}

export async function addBase(client: PoolClient, id: string, document: DraftDocument) {
  await client.query('INSERT INTO drawing_bases (drawing_id, revision, document) VALUES ($1, $2, $3)', [id, revisionOf(document), JSON.stringify(document)]);
}

/** Add edits that were checked against the drawing, and move the drawing on to the last one. */
export async function addEdits(client: PoolClient, id: string, entries: readonly JournalEntry[], userId: string | null = null) {
  for (const { savedAt, transaction: { operationId, operation, baseRevision, tag, changes } } of entries) {
    await client.query(`INSERT INTO drawing_edits (drawing_id, revision, operation_id, operation, tag, changes, saved_at, user_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [id, baseRevision + 1, operationId, operation, tag ?? null, JSON.stringify(changes), savedAt, userId]);
  }
  const last = entries.at(-1);
  if (last) await client.query('UPDATE drawings SET revision = $2, updated_at = $3 WHERE id = $1', [id, last.transaction.baseRevision + 1, last.savedAt]);
}
