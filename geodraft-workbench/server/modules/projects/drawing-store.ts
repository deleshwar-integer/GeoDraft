import type { Database } from '../../database/database.ts';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import type { OpenedDrawing, SavedView } from '../../../shared/projects/project-api.ts';
import { record } from '../auth/activity.ts';

/** The names of drawings, and where each person left them. Their lines and edits are in the draft store. */
export class DrawingStore {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  /** Open a drawing where this person left it, and put it on top of their recent drawings. */
  async open(user: CurrentUser, id: string): Promise<OpenedDrawing> {
    return this.database.use(async client => {
      const { rows } = await client.query<OpenedDrawing>(`
        WITH opened AS (
          INSERT INTO workspace_states (user_id, drawing_id) VALUES ($1, $2)
          ON CONFLICT (user_id, drawing_id) DO UPDATE SET opened_at = now() RETURNING drawing_id, view)
        SELECT drawings.id, drawings.run_id AS "runId", opened.view FROM drawings JOIN opened ON opened.drawing_id = drawings.id`, [user.id, id]);
      return rows[0];
    });
  }

  async saveView(user: CurrentUser, id: string, view: SavedView) {
    await this.database.use(client => client.query(`INSERT INTO workspace_states (user_id, drawing_id, view) VALUES ($1, $2, $3)
      ON CONFLICT (user_id, drawing_id) DO UPDATE SET view = excluded.view`, [user.id, id, JSON.stringify(view)]));
  }

  async rename(user: CurrentUser, id: string, name: string) {
    await this.database.transaction(async client => {
      const { rows: [{ project_id: projectId }] } = await client.query<{ project_id: string }>(
        'UPDATE drawings SET name = $2 WHERE id = $1 RETURNING project_id', [id, name]);
      await record(client, { userId: user.id, action: 'drawing-renamed', projectId, drawingId: id, details: { name } });
    });
  }

  async archive(user: CurrentUser, id: string, archived: boolean) {
    await this.database.transaction(async client => {
      const { rows: [{ project_id: projectId }] } = await client.query<{ project_id: string }>(
        'UPDATE drawings SET archived_at = CASE WHEN $2 THEN coalesce(archived_at, now()) END WHERE id = $1 RETURNING project_id', [id, archived]);
      await record(client, { userId: user.id, action: archived ? 'archived' : 'unarchived', projectId, drawingId: id });
    });
  }
}
