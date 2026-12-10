import type { FastifyReply } from 'fastify';
import type { EngineReply } from '../../http/engine-client.ts';
import { engineResponse, problem } from '../../http/replies.ts';
import { PLAT_FILES } from './plat-contracts.ts';

const ENGINE_URL = /^\/plat-runs\/([0-9a-f]{32})\/(.+)$/;

interface EngineScan {
  artifacts?: Record<string, string>;
  /** PDF page previews. A field-only scan has none, and the browser cannot reach them. */
  previews?: unknown;
  [key: string]: unknown;
}

/**
 * The engine's scan result, with its `/plat-runs/...` links turned into API links the browser can follow,
 * the saved scan's `id` added, and only the files the workbench serves listed.
 */
export function scanResponse(reply: FastifyReply, engineReply: EngineReply) {
  if (engineReply.status !== 201) return engineResponse(reply, engineReply);
  let scan: EngineScan;
  try {
    scan = JSON.parse(engineReply.body);
  } catch {
    return problem(reply, 502, 'The automation server sent an unreadable reply.');
  }
  const { previews: _previews, artifacts: engineArtifacts = {}, ...rest } = scan;
  const artifacts: Record<string, string> = {};
  let id = '';
  for (const [name, url] of Object.entries(engineArtifacts)) {
    const match = ENGINE_URL.exec(url);
    if (!match || !PLAT_FILES.has(name)) continue;
    id = match[1];
    artifacts[name] = '/api/plats/' + id + '/files/' + name;
  }
  return reply.code(201).send({ ...rest, id, artifacts });
}
