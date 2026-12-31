import type { FastifyInstance } from 'fastify';
import { SECTION_LIMITS, SECTION_STATUSES, type SectionArea, type SectionChanges, type SectionFields } from '../../../shared/sections/section-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import { Refusal } from '../../http/refusal.ts';
import { isUuid } from '../projects/project-store.ts';
import { readText } from '../projects/project-text.ts';
import type { SectionStore } from './section-store.ts';

type DrawingRoute = { Params: { id: string } };

class Invalid extends Error {}

const within = (value: unknown, limit: number) => typeof value === 'number' && Math.abs(value) <= limit;
const isId = (value: unknown): value is string => typeof value === 'string' && isUuid(value);

function readArea(value: unknown): SectionArea {
  const rings = Array.isArray(value) && value.length && value.every(Array.isArray) ? value as unknown[][] : null;
  if (!rings || rings.some(ring => ring.length < 3 || !ring.every(point => Array.isArray(point) && point.length === 2 && within(point[0], 180) && within(point[1], 90)))) {
    throw new Invalid('The area of a section needs at least three corners, each with a longitude and a latitude.');
  }
  if (rings.reduce((total, ring) => total + ring.length, 0) > SECTION_LIMITS.points) throw new Invalid(`The outline of a section can have up to ${SECTION_LIMITS.points} corners.`);
  return rings as SectionArea;
}

const READERS: { [Key in keyof SectionFields]: (value: unknown) => SectionFields[Key] } = {
  name(value) {
    const name = readText(value, SECTION_LIMITS.name);
    if (!name) throw new Invalid(`Enter a section name of up to ${SECTION_LIMITS.name} characters.`);
    return name;
  },
  area: readArea,
  color(value) {
    if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Invalid('Choose a colour for the section.');
    return value;
  },
  status(value) {
    const status = SECTION_STATUSES.find(item => item === value);
    if (!status) throw new Invalid('Choose the status of the section.');
    return status;
  },
  responsible(value) {
    if (value !== null && !isId(value)) throw new Invalid('Choose a responsible person.');
    return value;
  },
  notes(value) {
    const notes = readText(value, SECTION_LIMITS.notes);
    if (notes === null) throw new Invalid(`Notes can have up to ${SECTION_LIMITS.notes} characters.`);
    return notes;
  },
};

function readFields(value: unknown): Partial<SectionFields> {
  const body = jsonObject(value) ?? {};
  return Object.fromEntries(Object.entries(READERS).filter(([key]) => body[key] !== undefined).map(([key, read]) => [key, read(body[key])]));
}

function readList<T>(value: unknown, read: (item: unknown) => T): T[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > SECTION_LIMITS.sections) throw new Invalid(`Send up to ${SECTION_LIMITS.sections} sections.`);
  return value.map(read);
}

function readChanges(body: unknown): SectionChanges {
  const { add, change, remove } = jsonObject(body) ?? {};
  const readId = (id: unknown) => {
    if (!isId(id)) throw new Invalid('Say which section it is.');
    return id;
  };
  const changes = {
    add: readList(add, item => {
      const { name, area, color, ...rest } = readFields(item);
      if (!name || !area || !color) throw new Invalid('A new section needs a name, an area and a colour.');
      return { name, area, color, ...rest };
    }),
    change: readList(change, item => {
      const fields = readFields(item);
      if (!Object.keys(fields).length) throw new Invalid('Say what changes in the section.');
      return { id: readId(jsonObject(item)?.id), ...fields };
    }),
    remove: [...new Set(readList(remove, readId))],
  };
  if (!changes.add.length && !changes.change.length && !changes.remove.length) throw new Invalid('Say which sections to add, change or remove.');
  if (changes.change.some(({ id }) => changes.remove.includes(id))) throw new Invalid('A section cannot be changed and removed at once.');
  return changes;
}

const isStatusOnly = ({ add, change = [], remove }: SectionChanges) => !add?.length && !remove?.length
  && change.every(item => Object.keys(item).every(key => key === 'id' || key === 'status'));

export function registerSectionController(app: FastifyInstance, { sections }: { sections: SectionStore }) {
  app.get<DrawingRoute>('/api/drawings/:id/sections', { config: { access: { drawing: 'viewer' } } }, request => sections.list(request.params.id));

  app.post<DrawingRoute>('/api/drawings/:id/sections', { config: { access: { drawing: 'reviewer' } } }, async (request, reply) => {
    try {
      const changes = readChanges(request.body);
      // A reviewer says how far a section is. The rest is for editors.
      if (request.access === 'reviewer' && !isStatusOnly(changes)) throw new Refusal(403, 'You can review this project, but not change its sections. Ask its owner for access.');
      return await sections.change(request.user!, request.params.id, changes);
    } catch (error) {
      if (error instanceof Invalid) return problem(reply, 400, error.message);
      throw error;
    }
  });
}
