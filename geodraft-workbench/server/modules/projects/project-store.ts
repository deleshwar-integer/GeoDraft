import type { PoolClient } from 'pg';
import type { Database } from '../../database/database.ts';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import type { AccessLevel, DrawingSummary, ProjectDetails, ProjectMember, ProjectSummary, Visibility } from '../../../shared/projects/project-api.ts';
import { record } from '../auth/activity.ts';
import { Refusal } from '../../http/refusal.ts';
import type { RunArtifactStore } from '../runs/run-contracts.ts';

export const isUuid = (id: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
const isRunId = (id: string) => /^[0-9a-f]{32}$/.test(id);

interface AccessRow {
  id: string;
  visibility: Visibility;
  access: AccessLevel | null;
}

/** Projects, who may open them, and which runs belong to them. */
export class ProjectStore {
  private readonly database: Database;
  private readonly artifacts: RunArtifactStore;
  /** Which admin opened which project on which day, so that it is recorded once a day. */
  private readonly recorded = new Set<string>();

  constructor(database: Database, artifacts: RunArtifactStore) {
    this.database = database;
    this.artifacts = artifacts;
  }

  // ---- Access ------------------------------------------------------------------------------------------------------

  /** Null means that the person must not learn that the project exists. */
  async access(user: CurrentUser, projectId: string) {
    return isUuid(projectId) ? this.lookUp(user, 'projects.id = $2', projectId) : null;
  }

  async accessToRun(user: CurrentUser, runId: string) {
    return isRunId(runId) ? this.lookUp(user, 'projects.id = (SELECT project_id FROM runs WHERE id = $2)', runId) : null;
  }

  async accessToDrawing(user: CurrentUser, drawingId: string) {
    return isRunId(drawingId) ? this.lookUp(user, 'projects.id = (SELECT project_id FROM drawings WHERE id = $2)', drawingId) : null;
  }

  private async lookUp(user: CurrentUser, where: string, id: string): Promise<AccessLevel | null> {
    return this.database.use(async client => {
      const { rows: [project] } = await client.query<AccessRow>(`SELECT projects.id, projects.visibility, project_members.access FROM projects
        LEFT JOIN project_members ON project_members.project_id = projects.id AND project_members.user_id = $1 WHERE ${where}`, [user.id, id]);
      if (!project) return null;
      if (user.role !== 'admin') return project.access ?? (project.visibility === 'team' ? 'viewer' : null);
      if (!project.access) await this.recordAdminAccess(client, user, project.id);
      return 'owner';
    });
  }

  private async recordAdminAccess(client: PoolClient, user: CurrentUser, projectId: string) {
    const key = `${new Date().toISOString().slice(0, 10)} ${user.id} ${projectId}`;
    if (this.recorded.has(key)) return;
    await record(client, { userId: user.id, action: 'admin-access', projectId });
    this.recorded.add(key);
  }

  /** Whether a person may name this id in a request. An id that is neither a run nor a task belongs to something else. */
  async mayName(user: CurrentUser, id: string): Promise<boolean> {
    const known = await this.database.use(async client => (await client.query<{ run: boolean; owner: string | null }>(
      'SELECT EXISTS (SELECT 1 FROM runs WHERE id = $1) AS run, (SELECT user_id FROM engine_tasks WHERE id = $1) AS owner', [id])).rows[0]);
    if (known.run) return await this.accessToRun(user, id) !== null;
    if (known.owner) return known.owner === user.id;
    // A run that the engine has but the database does not know belongs to nobody yet.
    return await this.artifacts.catalog(id) === null;
  }

  async addTask(user: CurrentUser, id: string, kind: string) {
    await this.database.use(client => client.query('INSERT INTO engine_tasks (id, kind, user_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [id, kind, user.id]));
  }

  async ownsTask(user: CurrentUser, id: string) {
    return this.database.use(async client =>
      (await client.query('SELECT 1 FROM engine_tasks WHERE id = $1 AND user_id = $2', [id, user.id])).rows.length > 0);
  }

  // ---- Runs --------------------------------------------------------------------------------------------------------

  /** Where a new run goes. Throws when the person may not add to that project. */
  async destination(user: CurrentUser, projectId: unknown): Promise<string> {
    if (projectId === undefined) return this.database.transaction(client => personalProject(client, user.id));
    const access = typeof projectId === 'string' ? await this.access(user, projectId) : null;
    if (!access) throw new Refusal(404, 'This project does not exist, or it is not shared with you.');
    if (access !== 'editor' && access !== 'owner') throw new Refusal(403, 'You can view this project, but not add drawings to it.');
    const { rows } = await this.database.use(client => client.query('SELECT 1 FROM projects WHERE id = $1 AND archived_at IS NOT NULL', [projectId]));
    if (rows.length) throw new Refusal(409, 'This project is archived. Restore it first, or choose another one.');
    return projectId as string;
  }

  async runStarted(user: CurrentUser, runId: string, projectId: string) {
    await this.database.transaction(client => addRun(client, { id: runId, projectId, createdBy: user.id, createdAt: new Date(), status: 'running' }));
  }

  async runFinished(runId: string, status: 'success' | 'failure') {
    await this.database.use(client => client.query("UPDATE runs SET status = $2 WHERE id = $1 AND status = 'running'", [runId, status]));
  }

  /** Returns the drawing that was exported. */
  async recordExport(user: CurrentUser, runId: string, format: unknown, drawingId: unknown): Promise<string | undefined> {
    return this.database.use(async client => {
      // A run can have several drawings. The browser says which one it was, and the first one counts when that is not one of them.
      const { rows } = await client.query<{ id: string; project_id: string }>(
        'SELECT id, project_id FROM drawings WHERE run_id = $1 AND id IN ($1, $2) ORDER BY id = $1 LIMIT 1', [runId, typeof drawingId === 'string' ? drawingId : runId]);
      await record(client, { userId: user.id, action: 'exported', projectId: rows[0]?.project_id, drawingId: rows[0]?.id, details: { format: format === 'dxf' ? 'dxf' : 'zip' } });
      return rows[0]?.id;
    });
  }

  // ---- Projects ----------------------------------------------------------------------------------------------------

  async list(user: CurrentUser): Promise<ProjectSummary[]> {
    await this.settleRuns();
    return this.database.use(async client => {
      const projects = await client.query<Omit<ProjectSummary, 'drawings' | 'access'> & { access: AccessLevel | null }>(`
        SELECT projects.id, projects.name, number, client, location, description, archived_at IS NOT NULL AS archived, projects.visibility, mine.access, mine.access IS NOT NULL AS member,
          projects.personal_for IS NOT DISTINCT FROM $1::uuid AS personal,
          array(SELECT users.name FROM project_members JOIN users ON users.id = user_id WHERE project_id = projects.id AND access = 'owner' ORDER BY users.name) AS owners
        FROM projects LEFT JOIN project_members AS mine ON mine.project_id = projects.id AND mine.user_id = $1
        WHERE mine.access IS NOT NULL OR projects.visibility = 'team' OR $2
        ORDER BY projects.updated_at DESC`, [user.id, user.role === 'admin']);
      const drawings = await client.query<{ project_id: string; id: string; name: string; ready: boolean; edits: number; updated_at: Date; archived: boolean; opened_at: Date | null; checkpoint: string | null; checkpoint_at: Date | null; sections: DrawingSummary['sections'] }>(`
        SELECT drawings.project_id, drawings.id, drawings.name, runs.status = 'success' AS ready, drawings.updated_at,
          drawings.archived_at IS NOT NULL AS archived, workspace_states.opened_at,
          latest.name AS checkpoint, latest.created_at AS checkpoint_at,
          (SELECT json_build_object('total', count(*), 'done', count(*) FILTER (WHERE status = 'done')) FROM sections WHERE drawing_id = drawings.id) AS sections,
          (SELECT count(*)::int FROM drawing_edits WHERE drawing_id = drawings.id) AS edits
        FROM drawings JOIN runs ON runs.id = drawings.run_id
          LEFT JOIN LATERAL (SELECT name, created_at FROM checkpoints WHERE drawing_id = drawings.id ORDER BY revision DESC, created_at DESC LIMIT 1) AS latest ON true
          LEFT JOIN workspace_states ON workspace_states.drawing_id = drawings.id AND workspace_states.user_id = $2
        WHERE drawings.project_id = ANY($1) AND runs.status <> 'failure' ORDER BY drawings.updated_at DESC`, [projects.rows.map(project => project.id), user.id]);
      return projects.rows.map(project => ({
        ...project,
        access: user.role === 'admin' ? 'owner' : project.access ?? 'viewer',
        drawings: drawings.rows.filter(drawing => drawing.project_id === project.id).map(({ id, name, ready, edits, updated_at, archived, opened_at, checkpoint, checkpoint_at, sections }): DrawingSummary =>
          ({ id, name, ready, edits, archived, sections, updatedAt: updated_at.toISOString(), openedAt: opened_at?.toISOString() ?? null,
            checkpoint: checkpoint !== null && checkpoint_at ? { name: checkpoint, createdAt: checkpoint_at.toISOString() } : null })),
      }));
    });
  }

  /** A run whose browser was closed before it finished is still marked as running. Its files say how it ended. */
  private async settleRuns() {
    const running = await this.database.use(async client => (await client.query<{ id: string }>("SELECT id FROM runs WHERE status = 'running'")).rows);
    for (const { id } of running) {
      if (await isFinished(this.artifacts, id)) await this.runFinished(id, 'success');
    }
  }

  async create(user: CurrentUser, { name, number = '', client: customer = '', location = '', description = '' }: Partial<ProjectDetails> & { name: string }, visibility: Visibility): Promise<string> {
    return this.database.transaction(async client => {
      const { rows: [{ id }] } = await client.query<{ id: string }>(`INSERT INTO projects (name, visibility, number, client, location, description)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [name, visibility, number, customer, location, description]);
      await client.query("INSERT INTO project_members (project_id, user_id, access) VALUES ($1, $2, 'owner')", [id, user.id]);
      await record(client, { userId: user.id, action: 'project-created', projectId: id, details: { name, visibility } });
      return id;
    });
  }

  async change(user: CurrentUser, id: string, changes: Partial<ProjectDetails> & { visibility?: Visibility }) {
    await this.database.transaction(async client => {
      await client.query(`UPDATE projects SET name = coalesce($2, name), visibility = coalesce($3, visibility), number = coalesce($4, number),
        client = coalesce($5, client), location = coalesce($6, location), description = coalesce($7, description), updated_at = now() WHERE id = $1`,
        [id, changes.name, changes.visibility, changes.number, changes.client, changes.location, changes.description]);
      await record(client, { userId: user.id, action: 'project-changed', projectId: id, details: changes });
    });
  }

  async archive(user: CurrentUser, id: string, archived: boolean) {
    await this.database.transaction(async client => {
      const { rowCount } = await client.query(`UPDATE projects SET archived_at = CASE WHEN $2 THEN coalesce(archived_at, now()) END
        WHERE id = $1 AND personal_for IS NULL`, [id, archived]);
      if (!rowCount) throw new Refusal(409, '“My drawings” cannot be archived, because new drawings go there. Archive its drawings instead.');
      await record(client, { userId: user.id, action: archived ? 'archived' : 'unarchived', projectId: id });
    });
  }

  async members(id: string): Promise<ProjectMember[]> {
    return this.database.use(async client => (await client.query<ProjectMember>(`
      SELECT users.id, users.name, users.email, project_members.access, users.is_active AS active
      FROM project_members JOIN users ON users.id = user_id WHERE project_id = $1 ORDER BY users.name`, [id])).rows);
  }

  /** Give a person access, change it, or take it away with null. */
  async setMember(user: CurrentUser, projectId: string, personId: string, access: AccessLevel | null) {
    await this.database.transaction(async client => {
      // Changes to one project wait for each other, so that two owners cannot remove each other at the same moment.
      await client.query('SELECT 1 FROM projects WHERE id = $1 FOR UPDATE', [projectId]);
      if (access) {
        if (!(await client.query('SELECT 1 FROM users WHERE id = $1 AND is_active', [personId])).rows.length) throw new Refusal(404, 'This person no longer has an account.');
        await client.query(`INSERT INTO project_members (project_id, user_id, access) VALUES ($1, $2, $3)
          ON CONFLICT (project_id, user_id) DO UPDATE SET access = excluded.access`, [projectId, personId, access]);
      } else await client.query('DELETE FROM project_members WHERE project_id = $1 AND user_id = $2', [projectId, personId]);
      if (!(await client.query("SELECT 1 FROM project_members WHERE project_id = $1 AND access = 'owner'", [projectId])).rows.length) {
        throw new Refusal(409, 'A project needs at least one owner. Make someone else owner first.');
      }
      if (access !== 'editor' && access !== 'owner') {
        await client.query('DELETE FROM drawing_locks WHERE user_id = $1 AND drawing_id IN (SELECT id FROM drawings WHERE project_id = $2)', [personId, projectId]);
      }
      await record(client, { userId: user.id, action: 'member-changed', projectId, details: { person: personId, access } });
    });
  }
}

async function isFinished(artifacts: RunArtifactStore, runId: string) {
  return !!await artifacts.readReport(runId) && !!(await artifacts.catalog(runId))?.length;
}

/** The project that takes a person's drawings when they choose no other. */
export async function personalProject(client: PoolClient, userId: string): Promise<string> {
  const { rows: [added] } = await client.query<{ id: string }>(
    "INSERT INTO projects (name, personal_for) VALUES ('My drawings', $1) ON CONFLICT DO NOTHING RETURNING id", [userId]);
  if (added) {
    await client.query("INSERT INTO project_members (project_id, user_id, access) VALUES ($1, $2, 'owner')", [added.id, userId]);
    return added.id;
  }
  return (await client.query<{ id: string }>('SELECT id FROM projects WHERE personal_for = $1', [userId])).rows[0].id;
}

/** A run and its first drawing, which has the id of the run. A run that is there already stays as it is. */
export async function addRun(client: PoolClient, { id, projectId, createdBy, createdAt, status }:
{ id: string; projectId: string; createdBy: string | null; createdAt: Date; status: 'running' | 'success' | 'failure' }) {
  await client.query('INSERT INTO runs (id, project_id, created_by, created_at, status) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING',
    [id, projectId, createdBy, createdAt, status]);
  await client.query(`INSERT INTO drawings (id, project_id, run_id, name, created_at, updated_at)
    SELECT id, project_id, id, $2, $3, $3 FROM runs WHERE id = $1 ON CONFLICT DO NOTHING`, [id, `Drawing ${id.slice(0, 8)}`, createdAt]);
  await client.query('UPDATE projects SET updated_at = greatest(updated_at, $2) WHERE id = $1', [projectId, createdAt]);
}

/** What was there before the login goes to the first admin: projects without an owner, and runs the database does not know. */
export async function adoptUnowned(client: PoolClient, adminId: string, runs: readonly { id: string; createdAt: Date }[], artifacts: RunArtifactStore) {
  // The only project without an owner is the one that part 1 made for all drawings.
  await client.query(`UPDATE projects SET personal_for = $1, name = 'My drawings'
    WHERE id = (SELECT id FROM projects WHERE NOT EXISTS (SELECT 1 FROM project_members WHERE project_id = projects.id) LIMIT 1)
      AND NOT EXISTS (SELECT 1 FROM projects WHERE personal_for = $1)`, [adminId]);
  await client.query(`INSERT INTO project_members (project_id, user_id, access)
    SELECT id, $1, 'owner' FROM projects WHERE NOT EXISTS (SELECT 1 FROM project_members WHERE project_id = projects.id)`, [adminId]);
  const known = new Set((await client.query<{ id: string }>('SELECT id FROM runs')).rows.map(row => row.id));
  for (const { id, createdAt } of runs) {
    if (known.has(id)) continue;
    const status = await isFinished(artifacts, id) ? 'success' : 'failure';
    await addRun(client, { id, projectId: await personalProject(client, adminId), createdBy: null, createdAt, status });
  }
}
