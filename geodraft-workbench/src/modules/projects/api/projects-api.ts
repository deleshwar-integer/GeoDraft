import type { Person } from '../../../../shared/auth/auth-api';
import type { AccessLevel, OpenedDrawing, ProjectDetails, ProjectMember, ProjectSummary, SavedView, Visibility } from '../../../../shared/projects/project-api';
import { apiFetch, requestJson, sendJson } from '../../../shared/lib/http';

const project = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const drawing = (id: string) => `/api/drawings/${encodeURIComponent(id)}`;

export const getProjects = () => requestJson<ProjectSummary[]>('/api/projects');
export const createProject = (details: ProjectDetails) => sendJson<{ id: string }>('/api/projects', details);
export const changeProject = (id: string, changes: Partial<ProjectDetails> & { visibility?: Visibility }) => sendJson<void>(project(id), changes);
export const archiveProject = (id: string, archived: boolean) => sendJson<void>(`${project(id)}/archive`, { archived });
export const getMembers = (id: string) => requestJson<ProjectMember[]>(`${project(id)}/members`);
export const setMember = (id: string, person: string, access: AccessLevel | null) => sendJson<ProjectMember[]>(`${project(id)}/members`, { person, access });
export const getPeople = () => requestJson<Person[]>('/api/people');

export const openDrawing = (id: string) => sendJson<OpenedDrawing>(`${drawing(id)}/open`, {});
export const renameDrawing = (id: string, name: string) => sendJson<void>(drawing(id), { name });
/** Returns the new drawing. It starts from what is saved. */
export const copyDrawing = (id: string, name: string) => sendJson<{ id: string }>(`${drawing(id)}/copy`, { name });
export const archiveDrawing = (id: string, archived: boolean) => sendJson<void>(`${drawing(id)}/archive`, { archived });
/** Remember where this person is looking. Works while the page closes too. Nothing is lost when it fails, so nobody is told. */
export const saveView = (id: string, view: SavedView) => {
  apiFetch(`${drawing(id)}/view`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(view), keepalive: true }).catch(() => {});
};
