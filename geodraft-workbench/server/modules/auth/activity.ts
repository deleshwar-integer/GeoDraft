import type { PoolClient } from 'pg';

export interface Activity {
  userId: string | null;
  action: 'signed-in' | 'signed-out' | 'invited' | 'invitation-cancelled' | 'person-changed' | 'project-created' | 'project-changed'
    | 'member-changed' | 'admin-access' | 'editing-taken-over' | 'exported'
    | 'drawing-renamed' | 'drawing-copied' | 'archived' | 'unarchived' | 'checkpoint-made' | 'restored' | 'sections-changed'
    | 'note-added' | 'note-changed' | 'file-added' | 'file-removed' | 'links-changed' | 'references-changed';
  projectId?: string;
  drawingId?: string;
  details?: object;
}

export async function record(client: PoolClient, { userId, action, projectId, drawingId, details }: Activity) {
  await client.query('INSERT INTO activity_log (user_id, action, project_id, drawing_id, details) VALUES ($1, $2, $3, $4, $5)',
    [userId, action, projectId ?? null, drawingId ?? null, details ? JSON.stringify(details) : null]);
}
