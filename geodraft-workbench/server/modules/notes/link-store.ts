import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import { NOTE_LIMITS, type LinkRequest, type ProjectLink } from '../../../shared/notes/note-api.ts';
import type { Database } from '../../database/database.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';
import type { ProjectStore } from '../projects/project-store.ts';

/** Links from a project to other projects and to web pages. */
export class LinkStore {
  private readonly database: Database;
  private readonly projects: ProjectStore;

  constructor(database: Database, projects: ProjectStore) {
    this.database = database;
    this.projects = projects;
  }

  /** The name of a linked project is only there for someone who may open it. */
  async list(user: CurrentUser, projectId: string): Promise<ProjectLink[]> {
    return this.database.use(async client => (await client.query<ProjectLink>(`
      SELECT project_links.id, url, project_links.description,
        CASE WHEN linked.visibility = 'team' OR $3 OR EXISTS (SELECT 1 FROM project_members WHERE project_id = linked.id AND user_id = $2)
          THEN json_build_object('id', linked.id, 'name', linked.name) END AS project
      FROM project_links LEFT JOIN projects AS linked ON linked.id = linked_project_id
      WHERE project_links.project_id = $1 ORDER BY project_links.created_at, project_links.id`, [projectId, user.id, user.role === 'admin'])).rows
      .map(link => link.url === null ? link : { ...link, project: null }));
  }

  async change(user: CurrentUser, projectId: string, request: LinkRequest): Promise<ProjectLink[]> {
    if ('add' in request && 'project' in request.add) {
      if (request.add.project === projectId) throw new Refusal(400, 'Choose another project than this one.');
      if (!await this.projects.access(user, request.add.project)) throw new Refusal(404, 'That project does not exist, or it is not shared with you.');
    }
    await this.database.transaction(async client => {
      await client.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      if ('remove' in request) {
        const { rowCount } = await client.query('DELETE FROM project_links WHERE id = $1 AND project_id = $2', [request.remove, projectId]);
        if (!rowCount) throw new Refusal(404, 'This link was already removed.');
      } else {
        const { rows: [{ count }] } = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM project_links WHERE project_id = $1', [projectId]);
        if (count >= NOTE_LIMITS.links) throw new Refusal(409, `A project can have up to ${NOTE_LIMITS.links} links.`);
        const { add } = request;
        await client.query('INSERT INTO project_links (project_id, linked_project_id, url, description, user_id) VALUES ($1, $2, $3, $4, $5)',
          [projectId, 'project' in add ? add.project : null, 'url' in add ? add.url : null, add.description, user.id]);
      }
      await record(client, { userId: user.id, action: 'links-changed', projectId, details: request });
    });
    return this.list(user, projectId);
  }
}
