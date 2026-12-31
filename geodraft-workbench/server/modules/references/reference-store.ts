import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import type { DraftDocument } from '../../../shared/draft/draft-document.ts';
import { REFERENCE_LIMIT, type DrawingReference, type ReferenceLines, type ReferenceRequest } from '../../../shared/references/reference-api.ts';
import type { Database } from '../../database/database.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';
import type { CheckpointStore } from '../drafts/checkpoint-store.ts';
import type { PostgresDraftStore } from '../drafts/postgres-draft-store.ts';
import type { ProjectStore } from '../projects/project-store.ts';

const GONE = 'This drawing was already detached. Look at the references again.';
const NOT_SHARED = 'That drawing does not exist, or it is not shared with you.';

/** The lines that say what is there: curbs, right-of-way and what was drawn. Mapped road edges only where there is nothing better. */
export function referenceLines({ order, lines }: DraftDocument): ReferenceLines['lines'] {
  const all = order.map(id => lines[id]);
  const surveyed = all.some(({ layer }) => layer.startsWith('plat_'));
  return all.filter(({ layer }) => layer.startsWith('plat_') || layer === 'observed_road_edges' || (!surveyed && layer !== 'road_centerlines'))
    .map(({ layer, points }) => ({ layer, points }));
}

/** Other drawings shown underneath a drawing. Nothing here can change them. */
export class ReferenceStore {
  private readonly database: Database;
  private readonly projects: ProjectStore;
  private readonly drafts: PostgresDraftStore;
  private readonly checkpoints: CheckpointStore;

  constructor(database: Database, { projects, drafts, checkpoints }: { projects: ProjectStore; drafts: PostgresDraftStore; checkpoints: CheckpointStore }) {
    this.database = database;
    this.projects = projects;
    this.drafts = drafts;
    this.checkpoints = checkpoints;
  }

  /** The name of a drawing, and of its checkpoint, is only there for someone who may open it. */
  async list(user: CurrentUser, drawingId: string): Promise<DrawingReference[]> {
    return this.database.use(async client => (await client.query<DrawingReference>(`
      SELECT drawing_references.id, visible,
        CASE WHEN allowed THEN json_build_object('id', drawings.id, 'name', drawings.name, 'project', projects.name) END AS drawing,
        CASE WHEN allowed AND checkpoints.id IS NOT NULL THEN json_build_object('id', checkpoints.id, 'name', checkpoints.name) END AS checkpoint
      FROM drawing_references JOIN drawings ON drawings.id = referenced_id JOIN projects ON projects.id = drawings.project_id
        LEFT JOIN checkpoints ON checkpoints.id = checkpoint_id
        CROSS JOIN LATERAL (SELECT projects.visibility = 'team' OR $3 OR EXISTS (SELECT 1 FROM project_members WHERE project_id = projects.id AND user_id = $2) AS allowed) AS access
      WHERE drawing_references.drawing_id = $1 ORDER BY drawing_references.created_at, drawing_references.id`, [drawingId, user.id, user.role === 'admin'])).rows);
  }

  async change(user: CurrentUser, drawingId: string, request: ReferenceRequest): Promise<DrawingReference[]> {
    if ('add' in request) {
      if (request.add.drawing === drawingId) throw new Refusal(400, 'A drawing cannot be shown underneath itself.');
      if (!await this.projects.accessToDrawing(user, request.add.drawing)) throw new Refusal(404, NOT_SHARED);
    } else if ('change' in request && request.change.checkpoint !== undefined) await this.target(user, drawingId, request.change.id);
    await this.database.transaction(async client => {
      const { rows: [{ project_id: projectId }] } = await client.query<{ project_id: string }>('SELECT project_id FROM drawings WHERE id = $1 FOR UPDATE', [drawingId]);
      const requireCheckpoint = async (referenced: string, checkpoint: string | null) => {
        if (checkpoint && !(await client.query('SELECT 1 FROM checkpoints WHERE id = $1 AND drawing_id = $2', [checkpoint, referenced])).rows.length) throw new Refusal(404, 'That drawing has no such checkpoint.');
      };
      if ('add' in request) {
        const { drawing, checkpoint } = request.add;
        const { rows } = await client.query<{ referenced_id: string }>('SELECT referenced_id FROM drawing_references WHERE drawing_id = $1', [drawingId]);
        if (rows.some(row => row.referenced_id === drawing)) throw new Refusal(409, 'That drawing is already attached.');
        if (rows.length >= REFERENCE_LIMIT) throw new Refusal(409, `A drawing can have up to ${REFERENCE_LIMIT} references.`);
        await requireCheckpoint(drawing, checkpoint);
        await client.query('INSERT INTO drawing_references (drawing_id, referenced_id, checkpoint_id, user_id) VALUES ($1, $2, $3, $4)', [drawingId, drawing, checkpoint, user.id]);
      } else if ('change' in request) {
        const { id, checkpoint, visible } = request.change;
        const { rows: [reference] } = await client.query<{ referenced_id: string }>('SELECT referenced_id FROM drawing_references WHERE id = $1 AND drawing_id = $2', [id, drawingId]);
        if (!reference) throw new Refusal(404, GONE);
        if (checkpoint !== undefined) {
          await requireCheckpoint(reference.referenced_id, checkpoint);
          await client.query('UPDATE drawing_references SET checkpoint_id = $2 WHERE id = $1', [id, checkpoint]);
        }
        if (visible !== undefined) await client.query('UPDATE drawing_references SET visible = $2 WHERE id = $1', [id, visible]);
      } else {
        const { rowCount } = await client.query('DELETE FROM drawing_references WHERE id = $1 AND drawing_id = $2', [request.remove, drawingId]);
        if (!rowCount) throw new Refusal(404, GONE);
      }
      await record(client, { userId: user.id, action: 'references-changed', projectId, drawingId, details: request });
    });
    return this.list(user, drawingId);
  }

  async lines(user: CurrentUser, drawingId: string, id: string): Promise<ReferenceLines> {
    const { referenced, checkpoint } = await this.target(user, drawingId, id);
    const document = checkpoint ? (await this.checkpoints.document(referenced, checkpoint))?.document
      // Without edits, the drawing is what the engine extracted.
      : (await this.drafts.read(referenced))?.document ?? (await this.drafts.read(referenced, 0))?.document;
    return { lines: document ? referenceLines(document) : [] };
  }

  /** What a reference points to. Throws when the person may not open it. */
  private async target(user: CurrentUser, drawingId: string, id: string) {
    const { rows: [reference] } = await this.database.use(client => client.query<{ referenced: string; checkpoint: string | null }>(
      'SELECT referenced_id AS referenced, checkpoint_id AS checkpoint FROM drawing_references WHERE id = $1 AND drawing_id = $2', [id, drawingId]));
    if (!reference) throw new Refusal(404, GONE);
    if (!await this.projects.accessToDrawing(user, reference.referenced)) throw new Refusal(404, NOT_SHARED);
    return reference;
  }
}
