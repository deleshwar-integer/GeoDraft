import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import type { Database } from '../../database/database.ts';
import type { CurrentUser, Invitation, ManagedPerson, PeopleReply, Person, Role } from '../../../shared/auth/auth-api.ts';
import { Refusal } from '../../http/refusal.ts';
import { record } from './activity.ts';

export type LoginMethod = 'microsoft' | 'development';

export const SESSION_HOURS = 12;
const INVITATION_DAYS = 14;
/** Any fixed number. Changes of roles wait for each other, so that two admins cannot remove each other at the same moment. */
const ROLES_LOCK = 7_104_005;

const hashOf = (token: string) => createHash('sha256').update(token).digest();
const iso = (value: Date | null) => value?.toISOString() ?? null;

export const TEST_USERS: readonly { name: string; email: string; role: Role }[] = [
  { name: 'Test Admin', email: 'admin@geodraft.test', role: 'admin' },
  { name: 'Test Engineer One', email: 'engineer1@geodraft.test', role: 'engineer' },
  { name: 'Test Engineer Two', email: 'engineer2@geodraft.test', role: 'engineer' },
];

export async function addTestUsers(client: PoolClient) {
  for (const { name, email, role } of TEST_USERS) {
    await client.query('INSERT INTO users (name, email, role, is_test) VALUES ($1, $2, $3, true) ON CONFLICT DO NOTHING', [name, email, role]);
  }
}

/** Make someone an admin from the server's command line. This is how the first admin gets in. */
export async function makeAdmin(client: PoolClient, email: string, name: string) {
  await client.query(`INSERT INTO users (name, email, role) VALUES ($1, lower($2), 'admin')
    ON CONFLICT (email) DO UPDATE SET role = 'admin', is_active = true`, [name, email]);
}

/** The admin who gets what has no owner. */
export async function firstAdmin(client: PoolClient, login: LoginMethod): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM users WHERE role = 'admin' AND is_active ORDER BY is_test = $1 DESC, created_at LIMIT 1", [login === 'development']);
  if (!rows.length) throw new Error('GeoDraft has no admin yet. Run: pnpm auth:admin <email> "<name>"');
  return rows[0].id;
}

export class PeopleStore {
  private readonly database: Database;
  private readonly login: LoginMethod;

  constructor(database: Database, login: LoginMethod) {
    this.database = database;
    this.login = login;
  }

  async bySession(token: string): Promise<CurrentUser | null> {
    return this.database.use(async client => {
      const { rows } = await client.query<CurrentUser>(`
        SELECT users.id, users.name, users.email, users.role FROM sessions JOIN users ON users.id = sessions.user_id
        WHERE sessions.token_hash = $1 AND sessions.login = $2 AND sessions.expires_at > now() AND users.is_active`, [hashOf(token), this.login]);
      return rows[0] ?? null;
    });
  }

  /** Start a session and return its token. Only the browser ever has it. */
  private async startSession(client: PoolClient, userId: string) {
    const token = randomBytes(32).toString('base64url');
    await client.query('DELETE FROM sessions WHERE expires_at <= now()');
    await client.query('INSERT INTO sessions (token_hash, user_id, login, expires_at) VALUES ($1, $2, $3, now() + make_interval(hours => $4))',
      [hashOf(token), userId, this.login, SESSION_HOURS]);
    await client.query('UPDATE users SET last_seen_at = now() WHERE id = $1', [userId]);
    await record(client, { userId, action: 'signed-in' });
    return token;
  }

  async signOut(token: string, userId: string) {
    await this.database.transaction(async client => {
      await client.query('DELETE FROM sessions WHERE token_hash = $1', [hashOf(token)]);
      await client.query('DELETE FROM drawing_locks WHERE user_id = $1 AND NOT EXISTS (SELECT 1 FROM sessions WHERE user_id = $1)', [userId]);
      await record(client, { userId, action: 'signed-out' });
    });
  }

  async testUsers() {
    return this.database.use(async client => (await client.query<{ name: string; email: string; role: Role }>(`
      SELECT name, email, role FROM users WHERE is_test AND is_active
      UNION ALL SELECT email, email, role FROM invitations WHERE expires_at > now() ORDER BY role, name`)).rows);
  }

  /** Development login. Null when there is no such test user or invitation. */
  async signInAsTestUser(email: string): Promise<string | null> {
    if (this.login !== 'development') return null;
    return this.database.transaction(async client => {
      const { rows } = await client.query<{ id: string }>('SELECT id FROM users WHERE email = $1 AND is_test AND is_active', [email]);
      const id = rows[0]?.id ?? await this.acceptInvitation(client, { email, name: email, microsoftId: null });
      return id ? this.startSession(client, id) : null;
    });
  }

  /** Null when nobody invited this person, or when they were deactivated. */
  async signInWithMicrosoft(account: { microsoftId: string; email: string; name: string }): Promise<string | null> {
    return this.database.transaction(async client => {
      const known = await client.query<{ id: string; is_active: boolean }>('SELECT id, is_active FROM users WHERE microsoft_id = $1', [account.microsoftId]);
      if (known.rows.length) return known.rows[0].is_active ? this.startSession(client, known.rows[0].id) : null;
      // Someone an admin added by email signs in for the first time. From then on only this account counts, not the address.
      const added = await client.query<{ id: string }>(`UPDATE users SET microsoft_id = $1, name = $3
        WHERE email = $2 AND microsoft_id IS NULL AND is_active AND NOT is_test RETURNING id`, [account.microsoftId, account.email, account.name]);
      const id = added.rows[0]?.id ?? await this.acceptInvitation(client, account);
      return id ? this.startSession(client, id) : null;
    });
  }

  private async acceptInvitation(client: PoolClient, { email, name, microsoftId }: { email: string; name: string; microsoftId: string | null }) {
    const { rows } = await client.query<{ role: Role }>('DELETE FROM invitations WHERE email = $1 AND expires_at > now() RETURNING role', [email]);
    if (!rows.length) return null;
    const user = await client.query<{ id: string }>(`INSERT INTO users (name, email, role, microsoft_id, is_test) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT DO NOTHING RETURNING id`, [name, email, rows[0].role, microsoftId, this.login === 'development']);
    return user.rows[0]?.id ?? null;
  }

  /** Everyone a project can be shared with. */
  async active(): Promise<Person[]> {
    return this.database.use(async client =>
      (await client.query<Person>('SELECT id, name, email FROM users WHERE is_active AND is_test = $1 ORDER BY name', [this.login === 'development'])).rows);
  }

  async all(): Promise<PeopleReply> {
    return this.database.use(async client => {
      const people = await client.query<Omit<ManagedPerson, 'lastSeenAt'> & { last_seen_at: Date | null }>(`
        SELECT id, name, email, role, is_active AS active, is_test AS test, last_seen_at FROM users ORDER BY is_active DESC, name`);
      const invitations = await client.query<Omit<Invitation, 'expiresAt'> & { expires_at: Date }>(`
        SELECT invitations.id, invitations.email, invitations.role, users.name AS "invitedBy", expires_at
        FROM invitations JOIN users ON users.id = invited_by WHERE expires_at > now() ORDER BY invitations.email`);
      return {
        people: people.rows.map(({ last_seen_at, ...person }) => ({ ...person, lastSeenAt: iso(last_seen_at) })),
        invitations: invitations.rows.map(({ expires_at, ...invitation }) => ({ ...invitation, expiresAt: expires_at.toISOString() })),
      };
    });
  }

  async invite(by: string, email: string, role: Role) {
    await this.database.transaction(async client => {
      if ((await client.query('SELECT 1 FROM users WHERE email = $1', [email])).rows.length) throw new Refusal(409, 'This person already has an account.');
      await client.query(`INSERT INTO invitations (email, role, invited_by, expires_at) VALUES ($1, $2, $3, now() + make_interval(days => $4))
        ON CONFLICT (email) DO UPDATE SET role = excluded.role, invited_by = excluded.invited_by, expires_at = excluded.expires_at`, [email, role, by, INVITATION_DAYS]);
      await record(client, { userId: by, action: 'invited', details: { email, role } });
    });
  }

  async cancelInvitation(by: string, id: string) {
    await this.database.transaction(async client => {
      const { rows } = await client.query<{ email: string }>('DELETE FROM invitations WHERE id = $1 RETURNING email', [id]);
      if (rows.length) await record(client, { userId: by, action: 'invitation-cancelled', details: rows[0] });
    });
  }

  async change(by: string, id: string, changes: { role?: Role; active?: boolean }) {
    await this.database.transaction(async client => {
      await client.query('SELECT pg_advisory_xact_lock($1)', [ROLES_LOCK]);
      const { rows } = await client.query<{ id: string }>(`UPDATE users SET role = coalesce($2, role), is_active = coalesce($3, is_active)
        WHERE id = $1 RETURNING id`, [id, changes.role ?? null, changes.active ?? null]);
      if (!rows.length) throw new Refusal(404, 'This person no longer exists.');
      const admins = await client.query("SELECT 1 FROM users WHERE role = 'admin' AND is_active AND is_test = $1", [this.login === 'development']);
      if (!admins.rows.length) throw new Refusal(409, 'GeoDraft needs at least one admin.');
      if (changes.active === false) {
        await client.query('DELETE FROM sessions WHERE user_id = $1', [id]);
        await client.query('DELETE FROM drawing_locks WHERE user_id = $1', [id]);
      }
      await record(client, { userId: by, action: 'person-changed', details: { person: id, ...changes } });
    });
  }
}
