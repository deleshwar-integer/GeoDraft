import type { PoolClient } from 'pg';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import { NOTE_LIMITS, type NewNote, type Note, type NoteChanges } from '../../../shared/notes/note-api.ts';
import type { AccessLevel } from '../../../shared/projects/project-api.ts';
import type { Database } from '../../database/database.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';

const GONE = 'This note was deleted. Look at the notes again.';

/** A note can be changed by who wrote it, and by an owner of the project. */
export function requireOwn(user: CurrentUser, access: AccessLevel | null, author: string | null) {
  if (author !== user.id && access !== 'owner') throw new Refusal(403, 'Only the person who added this, or an owner of the project, can change it.');
}

export class NoteStore {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  /** The notes of a project and its drawings, newest first. */
  async list(projectId: string): Promise<Note[]> {
    return this.database.use(async client => (await client.query<Note>(`
      SELECT notes.id, drawing_id AS drawing, section_id AS section, point, body AS text, notes.created_at AS "createdAt",
        CASE WHEN author.id IS NOT NULL THEN json_build_object('id', author.id, 'name', author.name) END AS author,
        CASE WHEN resolved_at IS NOT NULL THEN json_build_object('by', resolver.name, 'at', resolved_at) END AS resolved,
        coalesce((SELECT json_agg(json_build_object('id', attachments.id, 'name', attachments.name, 'type', type, 'size', size, 'author', users.name, 'createdAt', attachments.created_at)
            ORDER BY attachments.created_at, attachments.id)
          FROM attachments LEFT JOIN users ON users.id = attachments.user_id WHERE note_id = notes.id AND attachments.removed_at IS NULL), '[]') AS files
      FROM notes LEFT JOIN users AS author ON author.id = notes.user_id LEFT JOIN users AS resolver ON resolver.id = resolved_by
      WHERE notes.project_id = $1 AND notes.removed_at IS NULL ORDER BY notes.created_at DESC, notes.id`, [projectId])).rows);
  }

  /** Returns the id of the new note. */
  async add(user: CurrentUser, projectId: string, { text, drawing = null, section = null, point = null }: NewNote): Promise<string> {
    return this.database.transaction(async client => {
      if (drawing && !(await client.query('SELECT 1 FROM drawings WHERE id = $1 AND project_id = $2', [drawing, projectId])).rows.length) {
        throw new Refusal(404, 'This project has no such drawing.');
      }
      await requireSection(client, drawing, section);
      const { rows: [{ count }] } = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM notes WHERE project_id = $1 AND removed_at IS NULL', [projectId]);
      if (count >= NOTE_LIMITS.notes) throw new Refusal(409, `A project can have up to ${NOTE_LIMITS.notes} notes.`);
      const { rows: [{ id }] } = await client.query<{ id: string }>(`INSERT INTO notes (project_id, drawing_id, section_id, point, body, user_id)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [projectId, drawing, section, point && JSON.stringify(point), text, user.id]);
      await record(client, { userId: user.id, action: 'note-added', projectId, drawingId: drawing ?? undefined, details: { note: id } });
      return id;
    });
  }

  async change(user: CurrentUser, access: AccessLevel | null, projectId: string, id: string, { text, section, point, resolved, removed }: NoteChanges) {
    await this.database.transaction(async client => {
      const { rows: [note] } = await client.query<{ user_id: string | null; drawing_id: string | null }>(
        'SELECT user_id, drawing_id FROM notes WHERE id = $1 AND project_id = $2 AND removed_at IS NULL FOR UPDATE', [id, projectId]);
      if (!note) throw new Refusal(404, GONE);
      // Anyone who reviews may say that a note is dealt with.
      if (text !== undefined || section !== undefined || point !== undefined || removed) requireOwn(user, access, note.user_id);
      if (!note.drawing_id && (section || point)) throw new Refusal(400, 'Only a note on a drawing can have a section or a place.');
      await requireSection(client, note.drawing_id, section ?? null);
      if (text !== undefined) await client.query('UPDATE notes SET body = $2 WHERE id = $1', [id, text]);
      if (section !== undefined) await client.query('UPDATE notes SET section_id = $2 WHERE id = $1', [id, section]);
      if (point !== undefined) await client.query('UPDATE notes SET point = $2 WHERE id = $1', [id, point && JSON.stringify(point)]);
      if (resolved !== undefined) {
        await client.query(`UPDATE notes SET resolved_at = CASE WHEN $2 THEN coalesce(resolved_at, now()) END,
          resolved_by = CASE WHEN $2 THEN coalesce(resolved_by, $3) END WHERE id = $1`, [id, resolved, user.id]);
      }
      await client.query('UPDATE notes SET updated_at = now(), removed_at = CASE WHEN $2 THEN now() END WHERE id = $1', [id, removed ?? false]);
      await record(client, { userId: user.id, action: 'note-changed', projectId, drawingId: note.drawing_id ?? undefined,
        details: { note: id, ...(text !== undefined && { text: true }), ...(section !== undefined && { section }), ...(point !== undefined && { point: true }), ...(resolved !== undefined && { resolved }), ...(removed && { removed }) } });
    });
  }
}

async function requireSection(client: PoolClient, drawing: string | null, section: string | null) {
  if (section && !(drawing && (await client.query('SELECT 1 FROM sections WHERE drawing_id = $1 AND id = $2', [drawing, section])).rows.length)) {
    throw new Refusal(409, 'This section is no longer there. Choose another one.');
  }
}
