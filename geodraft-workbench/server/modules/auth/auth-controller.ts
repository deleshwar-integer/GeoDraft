import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { SessionReply } from '../../../shared/auth/auth-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import { readCookie, SESSION_COOKIES, writeCookie } from './cookies.ts';
import type { LoginAttempt, MicrosoftLogin } from './microsoft-login.ts';
import { SESSION_HOURS, type PeopleStore } from './people-store.ts';

interface AuthControllerDependencies {
  people: PeopleStore;
  /** Null with development login. */
  microsoft: MicrosoftLogin | null;
  webOrigin?: URL;
  secureCookies: boolean;
}

const CALLBACK = '/api/auth/callback';
const ATTEMPT_SECONDS = 10 * 60;

export function registerAuthController(app: FastifyInstance, { people, microsoft, webOrigin, secureCookies }: AuthControllerDependencies) {
  const session = SESSION_COOKIES.session(secureCookies), attemptCookie = SESSION_COOKIES.attempt(secureCookies);
  // The request guard has checked the host already.
  const origin = (request: FastifyRequest) => webOrigin?.origin ?? `${request.protocol}://${request.host}`;

  app.get('/api/auth/session', { config: { access: 'public' } }, async (request, reply): Promise<SessionReply> => {
    reply.header('cache-control', 'no-store');
    if (microsoft) return { login: 'microsoft', user: request.user };
    return { login: 'development', user: request.user, testUsers: await people.testUsers() };
  });

  app.post('/api/auth/logout', { config: { access: 'user' } }, async (request, reply) => {
    await people.signOut(readCookie(request, session)!, request.user!.id);
    writeCookie(reply, session, '', 0, secureCookies);
    return reply.code(204).send();
  });

  if (!microsoft) {
    app.post('/api/auth/test-login', { config: { access: 'public' } }, async (request, reply) => {
      const email = jsonObject(request.body)?.email;
      const token = typeof email === 'string' ? await people.signInAsTestUser(email) : null;
      if (!token) return problem(reply, 403, 'There is no such test user.');
      writeCookie(reply, session, token, SESSION_HOURS * 3600, secureCookies);
      return reply.code(204).send();
    });
    return;
  }

  app.get('/api/auth/login', { config: { access: 'public' } }, async (request, reply) => {
    let started;
    try {
      started = await microsoft.start(origin(request) + CALLBACK);
    } catch (error) {
      request.log.error({ err: error }, 'Could not reach Microsoft sign-in');
      return reply.redirect('/?sign-in=unavailable');
    }
    writeCookie(reply, attemptCookie, Buffer.from(JSON.stringify(started.attempt)).toString('base64url'), ATTEMPT_SECONDS, secureCookies);
    return reply.redirect(started.url.href);
  });

  app.get(CALLBACK, { config: { access: 'public' } }, async (request, reply) => {
    const kept = readCookie(request, attemptCookie);
    writeCookie(reply, attemptCookie, '', 0, secureCookies);
    let account;
    try {
      const attempt = JSON.parse(Buffer.from(kept ?? '', 'base64url').toString()) as LoginAttempt;
      account = await microsoft.finish(new URL(request.url, origin(request)), attempt);
    } catch (error) {
      request.log.warn({ err: error }, 'A Microsoft sign-in did not succeed');
      return reply.redirect('/?sign-in=failed');
    }
    const token = await people.signInWithMicrosoft(account);
    if (!token) return reply.redirect('/?sign-in=not-invited&account=' + encodeURIComponent(account.email));
    writeCookie(reply, session, token, SESSION_HOURS * 3600, secureCookies);
    return reply.redirect('/');
  });
}

/** Without a database there are no people. The server is then reachable from this PC only. */
export function registerNoLogin(app: FastifyInstance) {
  app.get('/api/auth/session', { config: { access: 'public' } }, async (): Promise<SessionReply> =>
    ({ login: 'off', user: { id: 'local', name: 'This PC', email: '', role: 'admin' } }));
}
