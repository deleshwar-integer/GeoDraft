import type { PoolClient } from 'pg';
import type { Database } from '../../database/database.ts';
import type { CurrentUser, Person } from '../../../shared/auth/auth-api.ts';
import type { AccessLevel, EditingState } from '../../../shared/projects/project-api.ts';
import { includesAccess } from '../../../shared/projects/project-api.ts';
import { record } from '../auth/activity.ts';

/** A lock this old no longer counts, for example when a computer went to sleep. */
export const LOCK_MINUTES = 10;
const ACTIVE = `drawing_locks.active_at > now() - make_interval(mins => ${LOCK_MINUTES})`;

interface LockRow {
  editor: Person;
  requested: Person | null;
}

async function readLock(client: PoolClient, drawingId: string): Promise<LockRow | null> {
  const { rows } = await client.query<LockRow>(`
    SELECT json_build_object('id', editor.id, 'name', editor.name, 'email', editor.email) AS editor,
      CASE WHEN asking.id IS NOT NULL THEN json_build_object('id', asking.id, 'name', asking.name, 'email', asking.email) END AS requested
    FROM drawing_locks JOIN users AS editor ON editor.id = drawing_locks.user_id LEFT JOIN users AS asking ON asking.id = requested_by
    WHERE drawing_id = $1 AND ${ACTIVE}`, [drawingId]);
  return rows[0] ?? null;
}

/** Take the lock if it is free, or keep it. Returns who has it otherwise. The drawing's row must be locked already. */
export async function takeLock(client: PoolClient, drawingId: string, userId: string, force = false): Promise<Person | null> {
  await client.query(`INSERT INTO drawing_locks (drawing_id, user_id) VALUES ($1, $2)
    ON CONFLICT (drawing_id) DO UPDATE SET user_id = $2, active_at = now(),
      requested_by = CASE WHEN drawing_locks.user_id = $2 THEN drawing_locks.requested_by END
    WHERE drawing_locks.user_id = $2 OR NOT ${ACTIVE} OR $3`, [drawingId, userId, force]);
  const editor = (await readLock(client, drawingId))!.editor;
  return editor.id === userId ? null : editor;
}

/** Saving locks the drawing's row before the editing lock. Doing the same here keeps the two from waiting for each other. */
const lockDrawing = (client: PoolClient, id: string) => client.query('SELECT 1 FROM drawings WHERE id = $1 FOR UPDATE', [id]);

/** One person edits a drawing at a time. The others see it read-only. */
export class EditingStore {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  private async state(client: PoolClient, drawingId: string, user: CurrentUser, access: AccessLevel): Promise<EditingState> {
    const lock = await readLock(client, drawingId);
    const { rows } = await client.query<{ revision: number }>('SELECT revision FROM drawings WHERE id = $1', [drawingId]);
    return { revision: rows[0].revision, access, editor: lock?.editor ?? null, mine: lock?.editor.id === user.id, requestedBy: lock?.requested ?? null };
  }

  async read(drawingId: string, user: CurrentUser, access: AccessLevel) {
    return this.database.use(async client => this.state(client, drawingId, user, access));
  }

  /** Start editing, or say that this person is still at it. Only an owner can take over from someone else. */
  async edit(drawingId: string, user: CurrentUser, access: AccessLevel, takeOver: boolean) {
    return this.database.transaction(async client => {
      await lockDrawing(client, drawingId);
      const before = await readLock(client, drawingId);
      const force = takeOver && includesAccess(access, 'owner');
      const other = await takeLock(client, drawingId, user.id, force);
      if (force && !other && before && before.editor.id !== user.id) {
        await record(client, { userId: user.id, action: 'editing-taken-over', drawingId, details: { from: before.editor.id } });
      }
      return this.state(client, drawingId, user, access);
    });
  }

  async ask(drawingId: string, user: CurrentUser, access: AccessLevel) {
    return this.database.use(async client => {
      await client.query('UPDATE drawing_locks SET requested_by = $2 WHERE drawing_id = $1 AND user_id <> $2', [drawingId, user.id]);
      return this.state(client, drawingId, user, access);
    });
  }

  /** Stop editing, or stop waiting for it. The lock goes to whoever asked for it, so that nobody else is quicker. */
  async release(drawingId: string, user: CurrentUser) {
    await this.database.transaction(async client => {
      await lockDrawing(client, drawingId);
      await client.query('UPDATE drawing_locks SET requested_by = NULL WHERE drawing_id = $1 AND requested_by = $2', [drawingId, user.id]);
      const { rows } = await client.query<{ requested_by: string | null }>('DELETE FROM drawing_locks WHERE drawing_id = $1 AND user_id = $2 RETURNING requested_by', [drawingId, user.id]);
      if (rows[0]?.requested_by) await takeLock(client, drawingId, rows[0].requested_by);
    });
  }
}
