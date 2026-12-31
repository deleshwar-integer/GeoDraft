import type { FastifyInstance } from 'fastify';
import { ROLES, type Role } from '../../../shared/auth/auth-api.ts';
import { jsonObject } from '../../http/json-body.ts';
import { problem } from '../../http/replies.ts';
import { isUuid } from '../projects/project-store.ts';
import type { PeopleStore } from './people-store.ts';

const isRole = (value: unknown): value is Role => (ROLES as readonly unknown[]).includes(value);
const isEmail = (value: string) => value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);

export function registerPeopleController(app: FastifyInstance, { people }: { people: PeopleStore }) {
  app.get('/api/people', { config: { access: 'user' } }, () => people.active());

  app.get('/api/admin/people', { config: { access: 'admin' } }, () => people.all());

  app.post('/api/admin/people/invitations', { config: { access: 'admin' } }, async (request, reply) => {
    const body = jsonObject(request.body), role = body?.role;
    const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
    if (!isEmail(email) || !isRole(role)) return problem(reply, 400, 'Enter an email address and choose a role.');
    await people.invite(request.user!.id, email, role);
    return people.all();
  });

  app.post<{ Params: { id: string } }>('/api/admin/people/invitations/:id/cancel', { config: { access: 'admin' } }, async (request, reply) => {
    if (!isUuid(request.params.id)) return problem(reply, 404, 'This invitation no longer exists.');
    await people.cancelInvitation(request.user!.id, request.params.id);
    return people.all();
  });

  app.post<{ Params: { id: string } }>('/api/admin/people/:id', { config: { access: 'admin' } }, async (request, reply) => {
    const { id } = request.params, body = jsonObject(request.body), role = body?.role, active = body?.active;
    if (!isUuid(id)) return problem(reply, 404, 'This person no longer exists.');
    if ((role === undefined && active === undefined) || (role !== undefined && !isRole(role)) || (active !== undefined && typeof active !== 'boolean')) {
      return problem(reply, 400, 'Send a role, or whether the person is active.');
    }
    if (id === request.user!.id && active === false) return problem(reply, 409, 'You cannot deactivate yourself.');
    await people.change(request.user!.id, id, { role, active });
    return people.all();
  });
}
