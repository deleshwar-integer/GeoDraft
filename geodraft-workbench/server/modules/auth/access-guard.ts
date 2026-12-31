import type { FastifyContextConfig, FastifyInstance, FastifyRequest } from 'fastify';
import type { CurrentUser } from '../../../shared/auth/auth-api.ts';
import { includesAccess, type AccessLevel } from '../../../shared/projects/project-api.ts';
import { problem } from '../../http/replies.ts';
import type { ProjectStore } from '../projects/project-store.ts';
import { readCookie, SESSION_COOKIES } from './cookies.ts';
import type { PeopleStore } from './people-store.ts';

/**
 * Who may use a route. Every route under /api states it in its config, or the server does not start. For a run, a
 * drawing, a project or a task, `:id` in the address names it.
 */
export type AccessRule = 'public' | 'user' | 'admin' | { run: AccessLevel } | { drawing: AccessLevel } | { project: AccessLevel } | 'own-task';

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: AccessRule;
    /** The body may name runs and field scans anywhere in it. All of them must be open to the person. */
    namesRuns?: boolean;
    /** The reply's `id` names work that only the person who started it may read. */
    startsTask?: string;
  }
  interface FastifyInstance {
    apiRoutes: { method: string; url: string; access: AccessRule }[];
  }
  interface FastifyRequest {
    /** Null on public routes when nobody is signed in, and always when there is no login. */
    user: CurrentUser | null;
    /** What the person may do in the project that the address names. Null on other routes. */
    access: AccessLevel | null;
  }
}

const NOT_FOUND = 'This project does not exist, or it is not shared with you.';
const TOO_LOW: Record<AccessLevel, string> = {
  viewer: NOT_FOUND,
  reviewer: 'You can view this project, but not review it. Ask its owner for access.',
  editor: 'You can view this project, but not change it. Ask its owner for access.',
  owner: 'Only an owner of this project can do this.',
};

/** Every text in a request body that has the shape of a run id. */
function namedIds(value: unknown, found = new Set<string>()): Set<string> {
  if (typeof value === 'string') {
    if (/^[0-9a-f]{32}$/.test(value)) found.add(value);
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) namedIds(item, found);
  }
  return found;
}

/** Refuse to start with a route that nobody thought about. The rules are kept in `apiRoutes`. */
export function requireAccessRules(app: FastifyInstance) {
  const routes: FastifyInstance['apiRoutes'] = [];
  app.decorate('apiRoutes', routes);
  app.addHook('onRoute', route => {
    if (!route.url.startsWith('/api')) return;
    const access = (route.config as FastifyContextConfig | undefined)?.access;
    if (!access) throw new Error(`The route ${String(route.method)} ${route.url} has no access rule.`);
    routes.push({ method: String(route.method), url: route.url, access });
  });
}

/** Check every request before its route runs. Must be installed before the routes. */
export function installAccessGuard(app: FastifyInstance, { people, projects, secureCookies }: { people: PeopleStore; projects: ProjectStore; secureCookies: boolean }) {
  const allowed = async (user: CurrentUser, rule: AccessRule, request: FastifyRequest): Promise<AccessLevel | null> => {
    const { id } = request.params as { id: string };
    if (typeof rule === 'string') return null;
    if ('project' in rule) return projects.access(user, id);
    return 'run' in rule ? projects.accessToRun(user, id) : projects.accessToDrawing(user, id);
  };

  app.addHook('onRequest', async (request, reply) => {
    const rule = request.routeOptions.config.access;
    // Web files, and addresses that do not exist.
    if (!rule) return;
    // What one person may see must not stay in a cache that others use. Map tiles set a rule of their own later.
    reply.header('cache-control', 'private, no-store');
    const token = readCookie(request, SESSION_COOKIES.session(secureCookies));
    request.user = token ? await people.bySession(token) : null;
    if (rule === 'public') return;
    const { user } = request;
    if (!user) return problem(reply, 401, 'Sign in to continue.');
    if (rule === 'user') return;
    if (rule === 'admin') return user.role === 'admin' ? undefined : problem(reply, 403, 'Only an admin can do this.');
    if (rule === 'own-task') {
      return await projects.ownsTask(user, (request.params as { id: string }).id) ? undefined : problem(reply, 404, 'This is not available.');
    }
    const access = await allowed(user, rule, request);
    if (!access) return problem(reply, 404, NOT_FOUND);
    const needed = Object.values(rule)[0] as AccessLevel;
    if (!includesAccess(access, needed)) return problem(reply, 403, TOO_LOW[needed]);
    request.access = access;
  });

  app.addHook('preHandler', async (request, reply) => {
    if (!request.routeOptions.config.namesRuns || !request.user) return;
    for (const id of namedIds(request.body)) {
      if (!await projects.mayName(request.user, id)) return problem(reply, 404, NOT_FOUND);
    }
  });

  app.addHook('onSend', async (request, reply, payload) => {
    const kind = request.routeOptions.config.startsTask;
    if (!kind || !request.user || reply.statusCode >= 300) return payload;
    const { id } = JSON.parse(String(payload)) as { id?: unknown };
    if (typeof id === 'string') await projects.addTask(request.user, id, kind);
    return payload;
  });
}
