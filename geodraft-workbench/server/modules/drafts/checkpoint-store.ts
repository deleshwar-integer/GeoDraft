import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Database } from '../../database/database.ts';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import type { Checkpoint, RestoreReply } from '../../../shared/draft/checkpoint-api.ts';
import { revisionOf, type DraftDocument } from '../../../shared/draft/draft-document.ts';
import { diffDocuments } from '../../../shared/draft/draft-transactions.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';
import { takeLock } from './editing-store.ts';
import { addEdits, type PostgresDraftStore } from './postgres-draft-store.ts';

const NO_LINES = 'This run has no road lines to edit.';

/** Named versions of a drawing. Going back to one is a new edit on top, so nothing that came after it is lost. */
export class CheckpointStore {
  private readonly database: Database;
  private readonly drafts: PostgresDraftStore;

  constructor(database: Database, drafts: PostgresDraftStore) {
    this.database = database;
    this.drafts = drafts;
  }

  /** Newest first. */
  async list(drawingId: string): Promise<Checkpoint[]> {
    return this.database.use(async client => (await client.query<Omit<Checkpoint, 'createdAt'> & { created_at: Date }>(`
      SELECT checkpoints.id, revision, checkpoints.name, comment, kind, users.name AS author, checkpoints.created_at
      FROM checkpoints LEFT JOIN users ON users.id = user_id WHERE drawing_id = $1 ORDER BY checkpoints.created_at DESC, revision DESC`, [drawingId]))
      .rows.map(({ created_at, ...checkpoint }) => ({ ...checkpoint, createdAt: created_at.toISOString() })));
  }

  /** Null when the drawing has no such checkpoint. */
  async document(drawingId: string, id: string): Promise<DraftDocument | null> {
    return this.database.use(async client => (await readCheckpoint(client, drawingId, id))?.document ?? null);
  }

  /** Keep the drawing as it is saved now. */
  async create(user: CurrentUser, drawingId: string, { name, comment }: Pick<Checkpoint, 'name' | 'comment'>): Promise<string> {
    return this.database.transaction(async client => {
      const drawing = await this.drafts.lock(client, drawingId);
      if (!drawing) throw new Refusal(404, NO_LINES);
      const { rows: [{ id }] } = await client.query<{ id: string }>(`INSERT INTO checkpoints (drawing_id, revision, name, comment, kind, document, user_id)
        VALUES ($1, $2, $3, $4, 'manual', $5, $6) RETURNING id`, [drawingId, revisionOf(drawing.document), name, comment, JSON.stringify(drawing.document), user.id]);
      await record(client, { userId: user.id, action: 'checkpoint-made', projectId: drawing.projectId, drawingId, details: { name } });
      return id;
    });
  }

  /** Keep what went into an exported file. Edits that were exported before they were saved cannot be kept. */
  async exported(user: CurrentUser, drawingId: string, revision: number, format: string) {
    await this.database.transaction(async client => {
      const drawing = await this.drafts.lock(client, drawingId);
      if (!drawing?.last || revision < 1 || revision > revisionOf(drawing.document)) return;
      const document = revision === revisionOf(drawing.document) ? drawing.document : (await this.drafts.readRevision(client, drawingId, revision))?.document;
      if (document) await keep(client, user, drawingId, document, 'export', format === 'dxf' ? 'Exported as DXF' : 'Exported as CAD package');
    });
  }

  /** Make the drawing what it was at a checkpoint, or what the engine extracted. */
  async restore(user: CurrentUser, drawingId: string, checkpointId: string | null): Promise<RestoreReply> {
    return this.database.transaction(async client => {
      const drawing = await this.drafts.lock(client, drawingId);
      if (!drawing) throw new Refusal(404, NO_LINES);
      const editor = await takeLock(client, drawingId, user.id);
      if (editor) throw new Refusal(423, `${editor.name} is editing this drawing.`);
      const checkpoint = checkpointId === null ? null : await readCheckpoint(client, drawingId, checkpointId);
      if (checkpointId !== null && !checkpoint) throw new Refusal(404, 'This drawing has no such checkpoint.');
      const target = checkpoint?.document ?? (await this.drafts.readRevision(client, drawingId, 0))?.document;
      if (!target) throw new Refusal(409, 'What the engine extracted is no longer known for this drawing. Restore a checkpoint instead.');

      const revision = revisionOf(drawing.document), changes = diffDocuments(drawing.document, target);
      if (!changes.length) return { revision, changed: false };
      await keep(client, user, drawingId, drawing.document, checkpoint ? 'restore' : 'discard', checkpoint ? `Before restoring “${checkpoint.name}”` : 'Before discarding all edits');
      await addEdits(client, drawingId, [{ savedAt: new Date().toISOString(), transaction: {
        operationId: `restore:${randomBytes(8).toString('hex')}`, operation: checkpoint ? 'restore' : 'revert', baseRevision: revision, changes,
      } }], user.id);
      await record(client, { userId: user.id, action: 'restored', projectId: drawing.projectId, drawingId, details: { checkpoint: checkpoint?.name ?? null, revision: revision + 1 } });
      return { revision: revision + 1, changed: true };
    });
  }
}

/** A checkpoint that GeoDraft makes itself. One that already holds this revision is enough. */
async function keep(client: PoolClient, user: CurrentUser, drawingId: string, document: DraftDocument, kind: Checkpoint['kind'], name: string) {
  await client.query(`INSERT INTO checkpoints (drawing_id, revision, name, kind, document, user_id)
    SELECT $1, $2::int, $3, $4, $5, $6 WHERE NOT EXISTS (SELECT 1 FROM checkpoints WHERE drawing_id = $1 AND revision = $2::int)`,
    [drawingId, revisionOf(document), name, kind, JSON.stringify(document), user.id]);
}

async function readCheckpoint(client: PoolClient, drawingId: string, id: string) {
  const { rows } = await client.query<{ name: string; document: DraftDocument }>('SELECT name, document FROM checkpoints WHERE id = $1 AND drawing_id = $2', [id, drawingId]);
  return rows[0] ?? null;
}
