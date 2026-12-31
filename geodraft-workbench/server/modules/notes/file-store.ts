import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import { NOTE_LIMITS, type FileType, type ProjectFile } from '../../../shared/notes/note-api.ts';
import type { AccessLevel } from '../../../shared/projects/project-api.ts';
import type { Database } from '../../database/database.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';
import { requireOwn } from './note-store.ts';

/** What the contents are, whatever the name says. Null for everything that cannot be attached. */
export function typeOf(contents: Buffer): FileType | null {
  const starts = (text: string, at = 0) => contents.subarray(at, at + text.length).equals(Buffer.from(text, 'latin1'));
  if (starts('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (starts('\xff\xd8\xff')) return 'image/jpeg';
  if (starts('GIF87a') || starts('GIF89a')) return 'image/gif';
  if (starts('RIFF') && starts('WEBP', 8)) return 'image/webp';
  return starts('%PDF-') ? 'application/pdf' : null;
}

/** Screenshots and files of a project: the details in the database, the contents in a folder under the id. */
export class FileStore {
  private readonly database: Database;
  private readonly folder: string;

  constructor(database: Database, folder: string) {
    this.database = database;
    this.folder = folder;
  }

  /** The files of the project as a whole. Those of a note come with the note. */
  async list(projectId: string): Promise<ProjectFile[]> {
    return this.database.use(async client => (await client.query<ProjectFile>(`
      SELECT attachments.id, attachments.name, type, size, users.name AS author, attachments.created_at AS "createdAt"
      FROM attachments LEFT JOIN users ON users.id = user_id
      WHERE project_id = $1 AND note_id IS NULL AND removed_at IS NULL ORDER BY attachments.created_at DESC, attachments.id`, [projectId])).rows);
  }

  async add(user: CurrentUser, access: AccessLevel | null, projectId: string, noteId: string | null, name: string, contents: Buffer): Promise<string> {
    const type = typeOf(contents);
    if (!type) throw new Refusal(415, 'Only images (PNG, JPEG, WebP, GIF) and PDF files can be attached.');
    const id = randomUUID(), path = resolve(this.folder, id);
    await mkdir(this.folder, { recursive: true });
    try {
      // Written under another name first, so that a file is never there in part.
      await writeFile(`${path}.partial`, contents, { flag: 'wx' });
      await rename(`${path}.partial`, path);
      await this.database.transaction(async client => {
        // Uploads to one project wait for each other, so that the limit holds.
        await client.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
        let drawingId: string | undefined;
        if (noteId) {
          const { rows: [note] } = await client.query<{ user_id: string | null; drawing_id: string | null }>(
            'SELECT user_id, drawing_id FROM notes WHERE id = $1 AND project_id = $2 AND removed_at IS NULL', [noteId, projectId]);
          if (!note) throw new Refusal(404, 'The note of this file was deleted.');
          requireOwn(user, access, note.user_id);
          drawingId = note.drawing_id ?? undefined;
        }
        const { rows: [{ count }] } = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM attachments WHERE project_id = $1 AND removed_at IS NULL', [projectId]);
        if (count >= NOTE_LIMITS.files) throw new Refusal(409, `A project can have up to ${NOTE_LIMITS.files} files.`);
        await client.query('INSERT INTO attachments (id, project_id, note_id, name, type, size, sha256, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [id, projectId, noteId, name, type, contents.length, createHash('sha256').update(contents).digest('hex'), user.id]);
        await record(client, { userId: user.id, action: 'file-added', projectId, drawingId, details: { file: id, name } });
      });
      return id;
    } catch (error) {
      await rm(path, { force: true });
      await rm(`${path}.partial`, { force: true });
      throw error;
    }
  }

  async read(projectId: string, id: string): Promise<{ name: string; type: FileType; contents: Buffer }> {
    const file = await this.database.use(async client => (await client.query<{ name: string; type: FileType }>(`
      SELECT attachments.name, type FROM attachments LEFT JOIN notes ON notes.id = note_id
      WHERE attachments.id = $1 AND attachments.project_id = $2 AND attachments.removed_at IS NULL AND notes.removed_at IS NULL`, [id, projectId])).rows[0]);
    if (!file) throw new Refusal(404, 'This project has no such file.');
    try {
      return { ...file, contents: await readFile(resolve(this.folder, id)) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      throw new Refusal(404, `The contents of “${file.name}” are missing in the attachments folder. Restore a backup to get them back.`);
    }
  }

  /** Hides the file. Its contents stay on disk. */
  async remove(user: CurrentUser, access: AccessLevel | null, projectId: string, id: string) {
    await this.database.transaction(async client => {
      const { rows: [file] } = await client.query<{ user_id: string | null; name: string }>(
        'SELECT user_id, name FROM attachments WHERE id = $1 AND project_id = $2 AND removed_at IS NULL FOR UPDATE', [id, projectId]);
      if (!file) throw new Refusal(404, 'This project has no such file.');
      requireOwn(user, access, file.user_id);
      await client.query('UPDATE attachments SET removed_at = now() WHERE id = $1', [id]);
      await record(client, { userId: user.id, action: 'file-removed', projectId, details: { file: id, name: file.name } });
    });
  }
}
