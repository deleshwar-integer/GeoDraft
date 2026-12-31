import type { LinkRequest, NewNote, Note, NoteChanges, ProjectFile, ProjectLink } from '../../../../shared/notes/note-api';
import { requestJson, sendJson } from '../../../shared/lib/http';

const url = (projectId: string, part: string) => `/api/projects/${encodeURIComponent(projectId)}/${part}`;

/** Of the project and all its drawings, newest first. */
export const getNotes = (projectId: string) => requestJson<Note[]>(url(projectId, 'notes'));
export const addNote = (projectId: string, note: NewNote) => sendJson<{ id: string }>(url(projectId, 'notes'), note);
export const changeNote = (projectId: string, id: string, changes: NoteChanges) => sendJson<void>(url(projectId, `notes/${id}`), changes);

/** The files of the project as a whole. Those of a note come with the note. */
export const getFiles = (projectId: string) => requestJson<ProjectFile[]>(url(projectId, 'files'));
export const fileUrl = (projectId: string, id: string) => url(projectId, `files/${id}`);
export const addFile = (projectId: string, file: File, noteId?: string) => requestJson<{ id: string }>(
  `${url(projectId, 'files')}?${new URLSearchParams({ name: file.name, ...(noteId && { note: noteId }) })}`,
  { method: 'POST', headers: { 'content-type': file.type }, body: file });
export const removeFile = (projectId: string, id: string) => sendJson<void>(`${fileUrl(projectId, id)}/remove`, {});

export const getLinks = (projectId: string) => requestJson<ProjectLink[]>(url(projectId, 'links'));
/** Returns the new list. */
export const changeLinks = (projectId: string, request: LinkRequest) => sendJson<ProjectLink[]>(url(projectId, 'links'), request);
