import type { FastifyInstance } from 'fastify';
import { FILE_TYPES, NOTE_LIMITS, type LinkRequest, type NoteChanges } from '../../../shared/notes/note-api.ts';
import type { LngLat } from '../../../src/shared/types/geo.ts';
import { jsonObject } from '../../http/json-body.ts';
import { Refusal } from '../../http/refusal.ts';
import { isUuid } from '../projects/project-store.ts';
import { readText } from '../projects/project-text.ts';
import type { FileStore } from './file-store.ts';
import type { LinkStore } from './link-store.ts';
import type { NoteStore } from './note-store.ts';

type ProjectRoute = { Params: { id: string } };
type FileRoute = { Params: { id: string; file: string } };

const isId = (value: unknown): value is string => typeof value === 'string' && isUuid(value);

function readNoteText(value: unknown): string {
  const text = readText(value, NOTE_LIMITS.text);
  if (!text) throw new Refusal(400, `Write a note of up to ${NOTE_LIMITS.text} characters.`);
  return text;
}
function readSection(value: unknown): string | null {
  if (value !== null && !isId(value)) throw new Refusal(400, 'Choose the section of the note.');
  return value;
}
function readPoint(value: unknown): LngLat | null {
  if (value === null) return null;
  const within = (part: unknown, limit: number) => typeof part === 'number' && Math.abs(part) <= limit;
  if (!Array.isArray(value) || value.length !== 2 || !within(value[0], 180) || !within(value[1], 90)) throw new Refusal(400, 'The place of a note needs a longitude and a latitude.');
  return value as LngLat;
}

function readChanges(body: unknown): NoteChanges {
  const { text, section, point, resolved, removed } = jsonObject(body) ?? {};
  if ((resolved !== undefined && typeof resolved !== 'boolean') || (removed !== undefined && removed !== true)) throw new Refusal(400, 'Say what changes in the note.');
  const changes: NoteChanges = {
    ...(text !== undefined && { text: readNoteText(text) }), ...(section !== undefined && { section: readSection(section) }),
    ...(point !== undefined && { point: readPoint(point) }), ...(resolved !== undefined && { resolved }), ...(removed && { removed }),
  };
  if (!Object.keys(changes).length) throw new Refusal(400, 'Say what changes in the note.');
  return changes;
}

function readLink(body: unknown): LinkRequest {
  const request = jsonObject(body), add = jsonObject(request?.add);
  if (isId(request?.remove) && !add) return { remove: request.remove };
  const description = readText(add?.description ?? '', NOTE_LIMITS.linkDescription);
  if (description === null) throw new Refusal(400, `A description can have up to ${NOTE_LIMITS.linkDescription} characters.`);
  if (isId(add?.project)) return { add: { project: add.project, description } };
  const text = readText(add?.url, NOTE_LIMITS.url), url = text && URL.canParse(text) ? new URL(text) : null;
  // Anything else, such as javascript:, could do harm when someone clicks it.
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Refusal(400, 'Choose a project, or enter a web address that starts with https://.');
  return { add: { url: url.href, description } };
}

interface NoteControllerDependencies {
  notes: NoteStore;
  files: FileStore;
  links: LinkStore;
}

export async function registerNoteController(app: FastifyInstance, { notes, files, links }: NoteControllerDependencies) {
  app.get<ProjectRoute>('/api/projects/:id/notes', { config: { access: { project: 'viewer' } } }, request => notes.list(request.params.id));

  app.post<ProjectRoute>('/api/projects/:id/notes', { config: { access: { project: 'reviewer' } } }, async (request, reply) => {
    const body = jsonObject(request.body), drawing = body?.drawing ?? null;
    if (drawing !== null && typeof drawing !== 'string') throw new Refusal(400, 'Choose the drawing of the note.');
    const note = { text: readNoteText(body?.text), drawing, section: readSection(body?.section ?? null), point: readPoint(body?.point ?? null) };
    if (!drawing && (note.section || note.point)) throw new Refusal(400, 'Only a note on a drawing can have a section or a place.');
    return reply.code(201).send({ id: await notes.add(request.user!, request.params.id, note) });
  });

  app.post<{ Params: { id: string; note: string } }>('/api/projects/:id/notes/:note', { config: { access: { project: 'reviewer' } } }, async (request, reply) => {
    const { id, note } = request.params;
    if (!isId(note)) throw new Refusal(404, 'This project has no such note.');
    await notes.change(request.user!, request.access, id, note, readChanges(request.body));
    return reply.code(204).send();
  });

  app.get<ProjectRoute>('/api/projects/:id/links', { config: { access: { project: 'viewer' } } }, request => links.list(request.user!, request.params.id));

  app.post<ProjectRoute>('/api/projects/:id/links', { config: { access: { project: 'editor' } } }, request =>
    links.change(request.user!, request.params.id, readLink(request.body)));

  app.get<ProjectRoute>('/api/projects/:id/files', { config: { access: { project: 'viewer' } } }, request => files.list(request.params.id));

  // The file is the whole body. The parser lives in its own scope, so that the rest of the API accepts JSON only.
  await app.register(async upload => {
    upload.addContentTypeParser([...FILE_TYPES], { parseAs: 'buffer', bodyLimit: NOTE_LIMITS.fileBytes }, (_request, body, done) => done(null, body));

    upload.post<ProjectRoute & { Querystring: { name?: string; note?: string } }>('/api/projects/:id/files',
      { bodyLimit: NOTE_LIMITS.fileBytes, config: { access: { project: 'reviewer' } } }, async (request, reply) => {
        const { note = null } = request.query, name = readText(request.query.name, NOTE_LIMITS.fileName);
        if (!name) throw new Refusal(400, `The file needs a name of up to ${NOTE_LIMITS.fileName} characters.`);
        if (note !== null && !isId(note)) throw new Refusal(400, 'Say which note the file belongs to.');
        if (!Buffer.isBuffer(request.body)) throw new Refusal(415, 'Only images (PNG, JPEG, WebP, GIF) and PDF files can be attached.');
        return reply.code(201).send({ id: await files.add(request.user!, request.access, request.params.id, note, name, request.body) });
      });
  });

  app.get<FileRoute>('/api/projects/:id/files/:file', { config: { access: { project: 'viewer' } } }, async (request, reply) => {
    const { id, file } = request.params;
    if (!isId(file)) throw new Refusal(404, 'This project has no such file.');
    const { name, type, contents } = await files.read(id, file);
    // Files come from people, so a browser must only ever show them as a picture, or save them.
    return reply.type(type)
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('content-disposition', `${type.startsWith('image/') ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, letter => `%${letter.charCodeAt(0).toString(16)}`)}`)
      .send(contents);
  });

  app.post<FileRoute>('/api/projects/:id/files/:file/remove', { config: { access: { project: 'reviewer' } } }, async (request, reply) => {
    const { id, file } = request.params;
    if (!isId(file)) throw new Refusal(404, 'This project has no such file.');
    await files.remove(request.user!, request.access, id, file);
    return reply.code(204).send();
  });
}
