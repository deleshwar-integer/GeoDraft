import { randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Database } from '../../database/database.ts';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import type { Checkpoint, CheckpointDocument, RestoreReply } from '../../../shared/draft/checkpoint-api.ts';
import { revisionOf, type DraftDocument } from '../../../shared/draft/draft-document.ts';
import { diffDocuments } from '../../../shared/draft/draft-transactions.ts';
import type { Section } from '../../../shared/sections/section-api.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';
import { readSections, restoreSections } from '../sections/section-store.ts';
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
      SELECT checkpoints.id, revision, checkpoints.name, comment, kind, users.name AS author, checkpoints.created_at,
        json_array_length(sections) AS sections
      FROM checkpoints LEFT JOIN users ON users.id = user_id WHERE drawing_id = $1 ORDER BY checkpoints.created_at DESC, revision DESC`, [drawingId]))
      .rows.map(({ created_at, ...checkpoint }) => ({ ...checkpoint, createdAt: created_at.toISOString() })));
  }

  /** Null when the drawing has no such checkpoint. */
  async document(drawingId: string, id: string): Promise<CheckpointDocument | null> {
    return this.database.use(async client => {
      const checkpoint = await readCheckpoint(client, drawingId, id);
      return checkpoint && { document: checkpoint.document, sections: checkpoint.sections };
    });
  }

  /** Keep the drawing as it is saved now. */
  async create(user: CurrentUser, drawingId: string, { name, comment }: Pick<Checkpoint, 'name' | 'comment'>): Promise<string> {
    return this.database.transaction(async client => {
      const drawing = await this.drafts.lock(client, drawingId);
      if (!drawing) throw new Refusal(404, NO_LINES);
      const { rows: [{ id }] } = await client.query<{ id: string }>(`INSERT INTO checkpoints (drawing_id, revision, name, comment, kind, document, sections, user_id)
        VALUES ($1, $2, $3, $4, 'manual', $5, $6, $7) RETURNING id`,
      [drawingId, revisionOf(drawing.document), name, comment, JSON.stringify(drawing.document), JSON.stringify(await readSections(client, drawingId)), user.id]);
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

  /** Make the drawing and its sections what they were at a checkpoint, or the lines what the engine extracted. That leaves the sections as they are. */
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
      const sections = await readSections(client, drawingId);
      const moved = !!checkpoint?.sections && await restoreSections(client, drawingId, checkpoint.sections);
      if (!changes.length && !moved) return { revision, changed: false };
      await keepWith(client, user, drawingId, drawing.document, sections, checkpoint ? 'restore' : 'discard', checkpoint ? `Before restoring “${checkpoint.name}”` : 'Before discarding all edits');
      if (changes.length) await addEdits(client, drawingId, [{ savedAt: new Date().toISOString(), transaction: {
        operationId: `restore:${randomBytes(8).toString('hex')}`, operation: checkpoint ? 'restore' : 'revert', baseRevision: revision, changes,
      } }], user.id);
      const restored = changes.length ? revision + 1 : revision;
      await record(client, { userId: user.id, action: 'restored', projectId: drawing.projectId, drawingId, details: { checkpoint: checkpoint?.name ?? null, revision: restored } });
      return { revision: restored, changed: true };
    });
  }
}

/** A checkpoint that GeoDraft makes itself, with the sections as they are now. */
async function keep(client: PoolClient, user: CurrentUser, drawingId: string, document: DraftDocument, kind: Checkpoint['kind'], name: string) {
  await keepWith(client, user, drawingId, document, await readSections(client, drawingId), kind, name);
}

/** One that already holds this revision and these sections is enough. Without sections, so is one from before there were any. */
async function keepWith(client: PoolClient, user: CurrentUser, drawingId: string, document: DraftDocument, sections: readonly Section[], kind: Checkpoint['kind'], name: string) {
  await client.query(`INSERT INTO checkpoints (drawing_id, revision, name, kind, document, sections, user_id)
    SELECT $1, $2::int, $3, $4, $5, $6::json, $7 WHERE NOT EXISTS (SELECT 1 FROM checkpoints
      WHERE drawing_id = $1 AND revision = $2::int AND coalesce(sections::jsonb, '[]') = $6::json::jsonb)`,
    [drawingId, revisionOf(document), name, kind, JSON.stringify(document), JSON.stringify(sections), user.id]);
}

async function readCheckpoint(client: PoolClient, drawingId: string, id: string) {
  const { rows } = await client.query<{ name: string } & CheckpointDocument>('SELECT name, document, sections FROM checkpoints WHERE id = $1 AND drawing_id = $2', [id, drawingId]);
  return rows[0] ?? null;
}
