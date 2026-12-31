import type { PoolClient } from 'pg';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import { SECTION_LIMITS, type Section, type SectionChanges } from '../../../shared/sections/section-api.ts';
import type { Database } from '../../database/database.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from '../auth/activity.ts';

const COLUMNS: Record<string, string> = { name: 'name', area: 'area', color: 'color', status: 'status', responsible: 'responsible_id', notes: 'notes' };

/** The sections of a drawing, in order. */
export async function readSections(client: PoolClient, drawingId: string): Promise<Section[]> {
  return (await client.query<Section>(`
    SELECT sections.id, number, sections.name, area, color, status, notes,
      CASE WHEN users.id IS NOT NULL THEN json_build_object('id', users.id, 'name', users.name) END AS responsible
    FROM sections LEFT JOIN users ON users.id = responsible_id WHERE drawing_id = $1 ORDER BY number, sections.id`, [drawingId])).rows;
}

/** Make the sections what they were when `sections` was read. Returns false when they already are. */
export async function restoreSections(client: PoolClient, drawingId: string, sections: readonly Section[]): Promise<boolean> {
  const before = await readSections(client, drawingId);
  // The name of a person is theirs to change. It is no part of the section.
  const plain = (list: readonly Section[]) => JSON.stringify(list.map(({ id, number, name, area, color, status, responsible, notes }) =>
    [id, number, name, area, color, status, responsible?.id ?? null, notes]));
  if (plain(before) === plain(sections)) return false;
  await client.query('DELETE FROM sections WHERE drawing_id = $1 AND id <> ALL($2::uuid[])', [drawingId, sections.map(section => section.id)]);
  for (const { id, number, name, area, color, status, responsible, notes } of sections) {
    await client.query(`INSERT INTO sections (drawing_id, id, number, name, area, color, status, responsible_id, notes) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      ON CONFLICT (drawing_id, id) DO UPDATE SET number = excluded.number, name = excluded.name, area = excluded.area, color = excluded.color,
        status = excluded.status, responsible_id = excluded.responsible_id, notes = excluded.notes, updated_at = now()`,
    [drawingId, id, number, name, JSON.stringify(area), color, status, responsible?.id ?? null, notes]);
  }
  return true;
}

/** Areas that divide the work on a drawing. They are no part of its lines, so changing them needs no editing lock. */
export class SectionStore {
  private readonly database: Database;

  constructor(database: Database) {
    this.database = database;
  }

  async list(drawingId: string) {
    return this.database.use(client => readSections(client, drawingId));
  }

  async change(user: CurrentUser, drawingId: string, { add = [], change = [], remove = [] }: SectionChanges): Promise<Section[]> {
    return this.database.transaction(async client => {
      // One change at a time, so that two new sections do not get the same number.
      const { rows: [{ project_id: projectId }] } = await client.query<{ project_id: string }>('SELECT project_id FROM drawings WHERE id = $1 FOR UPDATE', [drawingId]);
      const before = new Map((await readSections(client, drawingId)).map(section => [section.id, section]));
      if ([...remove, ...change.map(({ id }) => id)].some(id => !before.has(id))) throw new Refusal(409, 'Someone else changed the sections. Look at them again and repeat your change.');
      if (before.size - remove.length + add.length > SECTION_LIMITS.sections) throw new Refusal(409, `A drawing can have up to ${SECTION_LIMITS.sections} sections.`);
      const people = [...add, ...change].flatMap(({ responsible }) => responsible ?? []);
      const { rows: members } = await client.query<{ id: string }>('SELECT user_id AS id FROM project_members WHERE project_id = $1 AND user_id = ANY($2::uuid[])', [projectId, people]);
      if (people.some(id => !members.some(member => member.id === id))) throw new Refusal(409, 'The responsible person must be a member of the project.');

      if (remove.length) await client.query('DELETE FROM sections WHERE drawing_id = $1 AND id = ANY($2::uuid[])', [drawingId, remove]);
      for (const { id, ...fields } of change) {
        const entries = Object.entries(fields).filter(([, value]) => value !== undefined);
        const values = entries.map(([key, value]) => key === 'area' ? JSON.stringify(value) : value);
        await client.query(`UPDATE sections SET ${entries.map(([key], index) => `${COLUMNS[key]} = $${index + 3}`).join(', ')}, updated_at = now() WHERE drawing_id = $1 AND id = $2`,
          [drawingId, id, ...values]);
      }
      for (const { name, area, color, status = 'not-started', responsible = null, notes = '' } of add) {
        await client.query(`INSERT INTO sections (drawing_id, number, name, area, color, status, responsible_id, notes)
          SELECT $1, coalesce(max(number), 0) + 1, $2, $3, $4, $5, $6, $7 FROM sections WHERE drawing_id = $1`,
        [drawingId, name, JSON.stringify(area), color, status, responsible, notes]);
      }
      await record(client, { userId: user.id, action: 'sections-changed', projectId, drawingId, details: {
        added: add.map(section => section.name), removed: remove.map(id => before.get(id)!.name),
        // Coordinates and notes can be long, so only that they changed is kept.
        changed: change.map(({ id, area, notes, ...fields }) => ({ section: before.get(id)!.name, ...fields, ...(area && { area: true }), ...(notes !== undefined && { notes: true }) })),
      } });
      return readSections(client, drawingId);
    });
  }
}
