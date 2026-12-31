import type { Person } from '../../../../shared/auth/auth-api';
import type { AccessLevel, ProjectMember, ProjectSummary, Visibility } from '../../../../shared/projects/project-api';
import { requestJson, sendJson } from '../../../shared/lib/http';

const project = (id: string) => `/api/projects/${encodeURIComponent(id)}`;

export const getProjects = () => requestJson<ProjectSummary[]>('/api/projects');
export const createProject = (name: string) => sendJson<{ id: string }>('/api/projects', { name });
export const changeProject = (id: string, changes: { name?: string; visibility?: Visibility }) => sendJson<void>(project(id), changes);
export const getMembers = (id: string) => requestJson<ProjectMember[]>(`${project(id)}/members`);
export const setMember = (id: string, person: string, access: AccessLevel | null) => sendJson<ProjectMember[]>(`${project(id)}/members`, { person, access });
export const getPeople = () => requestJson<Person[]>('/api/people');
