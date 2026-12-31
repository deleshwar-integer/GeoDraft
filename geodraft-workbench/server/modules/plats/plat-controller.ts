import type { FastifyInstance } from 'fastify';
import { ENGINE_DOWN, engineFileResponse, problem, respondFromEngine } from '../../http/replies.ts';
import { isPlatId, PLAT_FILES, type PlatEngine } from './plat-contracts.ts';
import { scanResponse } from './plat-view.ts';

interface PlatControllerDependencies {
  engine: PlatEngine;
}

/** The engine's own limit for one upload. */
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;

export async function registerPlatController(app: FastifyInstance, { engine }: PlatControllerDependencies) {
  // The engine reads the multipart body itself, so this parser only collects the bytes. It lives in its own scope
  // so the rest of the API keeps its 8 MiB limit and accepts JSON only.
  await app.register(async upload => {
    upload.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: MAX_UPLOAD_BYTES },
      (_request, body, done) => done(null, body));

    upload.post('/api/plats/upload', { bodyLimit: MAX_UPLOAD_BYTES, config: { access: 'user', startsTask: 'field-scan' } }, async (request, reply) => {
      const contentType = request.headers['content-type'];
      if (!contentType || !Buffer.isBuffer(request.body)) {
        return problem(reply, 415, 'Choose the GeoPackage using the field upload form.');
      }
      const uploadId = request.headers['x-plat-upload-id'];
      if (uploadId !== undefined && (typeof uploadId !== 'string' || !isPlatId(uploadId))) {
        return problem(reply, 400, 'Invalid upload progress ID.');
      }
      let engineReply;
      try {
        engineReply = await engine.upload(contentType, request.body, uploadId);
      } catch (error) {
        request.log.warn({ err: error }, 'Automation engine unavailable');
        return problem(reply, 502, ENGINE_DOWN);
      }
      return scanResponse(reply, engineReply);
    });
  });

  // The browser makes this id up before the upload. The reply says how far the scan is, and nothing about its contents.
  app.get<{ Params: { id: string } }>('/api/plats/progress/:id', { config: { access: 'user' } }, (request, reply) => {
    const { id } = request.params;
    if (!isPlatId(id)) return problem(reply, 400, 'Invalid upload progress ID.');
    return respondFromEngine(request.log, reply, () => engine.getProgress(id));
  });

  app.get<{ Params: { id: string; name: string } }>('/api/plats/:id/files/:name', { config: { access: 'own-task' } }, async (request, reply) => {
    const { id, name } = request.params;
    if (!isPlatId(id) || !PLAT_FILES.has(name)) return problem(reply, 404, 'File unavailable.');
    try {
      return engineFileResponse(reply, await engine.getFile(id, name));
    } catch (error) {
      request.log.warn({ err: error }, 'Automation engine unavailable');
      return problem(reply, 502, ENGINE_DOWN);
    }
  });
}
