import type { FastifyInstance } from 'fastify';
import { ALWAYS_ON, type ToolAccessReply } from '../../../shared/settings/tool-access.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import type { ToolAccessStore } from './tool-access-contracts.ts';

const TOOL_NAME = /^[A-Z][A-Z0-9]{0,31}$/;
const MOST_CHANGES = 200;

function readChanges(body: unknown): Map<string, boolean> | null {
  const changes = jsonObject(jsonObject(body)?.changes);
  if (!changes) return null;
  const entries = Object.entries(changes);
  if (!entries.length || entries.length > MOST_CHANGES) return null;
  return entries.every((entry): entry is [string, boolean] => TOOL_NAME.test(entry[0]) && typeof entry[1] === 'boolean') ? new Map(entries) : null;
}

/** Which drafting tools are available. Only an admin can change them. */
export function registerToolAccessController(app: FastifyInstance, { tools }: { tools: ToolAccessStore }) {
  const current = (): ToolAccessReply => ({ tools: tools.chosen() });

  app.get('/api/settings/drafting-tools', { config: { access: 'user' } }, async () => current());

  app.post('/api/settings/drafting-tools', { config: { access: 'admin' } }, async (request, reply) => {
    const changes = readChanges(request.body);
    if (!changes) return problem(reply, 400, 'Send the tools to change as names with true or false.');
    const fixed = [...changes].find(([name, enabled]) => !enabled && ALWAYS_ON.includes(name));
    if (fixed) return problem(reply, 400, `${fixed[0]} cannot be switched off.`);
    tools.save(changes);
    return current();
  });
}
