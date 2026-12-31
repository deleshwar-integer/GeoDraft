import { describe, expect, it } from 'vitest';
import type { DrawingSummary, ProjectSummary } from '../../../../shared/projects/project-api';
import { findProjects, recentDrawings } from './find-projects';

const drawing = (id: string, name: string, extra: Partial<DrawingSummary> = {}): DrawingSummary =>
  ({ id, name, ready: true, edits: 0, updatedAt: '2026-01-01T00:00:00.000Z', archived: false, openedAt: null, checkpoint: null, sections: { total: 0, done: 0 }, ...extra });
const project = (name: string, drawings: DrawingSummary[], extra: Partial<ProjectSummary> = {}): ProjectSummary =>
  ({ id: name, name, number: '', client: '', location: '', description: '', access: 'owner', member: true, visibility: 'private', personal: false, owners: ['Ana'], archived: false, drawings, ...extra });

const projects = [
  project('Highland Park', [drawing('aa11', 'North side', { openedAt: '2026-01-02T00:00:00.000Z' }), drawing('bb22', 'South side', { archived: true, openedAt: '2026-01-09T00:00:00.000Z' })], { client: 'City of Chicago', number: 'IL-204' }),
  project('Raleigh', [drawing('cc33', 'Union Square north', { openedAt: '2026-01-05T00:00:00.000Z' })]),
  project('Old', [drawing('dd44', 'Main', { openedAt: '2026-01-08T00:00:00.000Z' })], { archived: true }),
];
const found = (query: string, archived = false) => findProjects(projects, query, archived).map(({ name, drawings }) => [name, ...drawings.map(item => item.name)]);

describe('findProjects', () => {
  it('leaves out what is archived unless it is asked for', () => {
    expect(found('')).toEqual([['Highland Park', 'North side'], ['Raleigh', 'Union Square north']]);
    expect(found('', true)).toEqual([['Highland Park', 'North side', 'South side'], ['Raleigh', 'Union Square north'], ['Old', 'Main']]);
  });
  it('finds projects by their details and drawings by name or ID, whatever the case', () => {
    expect(found('il-204')).toEqual([['Highland Park', 'North side']]);
    expect(found('NORTH')).toEqual([['Highland Park', 'North side'], ['Raleigh', 'Union Square north']]);
    expect(found('chicago north')).toEqual([['Highland Park', 'North side']]);
    expect(found('cc3')).toEqual([['Raleigh', 'Union Square north']]);
    expect(found('raleigh south')).toEqual([]);
  });
});

it('lists what was opened last first, without archived drawings', () => {
  expect(recentDrawings(projects).map(item => item.drawing.id)).toEqual(['cc33', 'aa11']);
  expect(recentDrawings(projects, 1)).toHaveLength(1);
});
