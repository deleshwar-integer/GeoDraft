import { readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { DatabaseUnavailable, Refusal } from '../http/refusal.ts';
import { problem } from '../http/replies.ts';

const MIGRATIONS = resolve(import.meta.dirname, 'migrations');
/** Any fixed number will do. It keeps two servers from changing the schema at the same time. */
const MIGRATION_LOCK = 7_104_004;
/** Lost connection, server shutting down or starting. */
export const isConnectionError = (error: unknown) => /^(08|57P)/.test(String((error as { code?: unknown } | null)?.code ?? ''))
  || (error instanceof Error && error.message.startsWith('Connection terminated'));

/** PostgreSQL. It connects on first use and brings the schema up to date then, so the server can start before the database. */
export class Database {
  private readonly pool: pg.Pool;
  private readonly prepare: (client: pg.PoolClient) => Promise<void>;
  private prepared: Promise<void> | null = null;

  /** `prepare` runs once, after the migrations and before anything else. */
  constructor(url: string, prepare: (client: pg.PoolClient) => Promise<void> = async () => {}) {
    this.pool = new pg.Pool({ connectionString: url, max: 10, connectionTimeoutMillis: 5000 });
    // An idle connection that breaks is replaced on the next use. Without a listener it would end the process.
    this.pool.on('error', () => {});
    this.prepare = prepare;
  }

  /** Run a task on one connection, for reading. */
  async use<T>(task: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    await this.ready();
    return this.connected(task);
  }

  /** Run a task that is saved as a whole or not at all. */
  async transaction<T>(task: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    await this.ready();
    return this.connected(client => inTransaction(client, () => task(client)));
  }

  close() {
    return this.pool.end();
  }

  ready(): Promise<void> {
    this.prepared ??= this.connected(async client => {
      await migrate(client);
      await this.prepare(client);
    }).catch(error => {
      this.prepared = null;
      throw error;
    });
    return this.prepared;
  }

  private async connected<T>(task: (client: pg.PoolClient) => Promise<T>): Promise<T> {
    let client: pg.PoolClient;
    try {
      client = await this.pool.connect();
    } catch (error) {
      throw new DatabaseUnavailable('Could not connect to the database.', { cause: error });
    }
    let broken = false;
    try {
      return await task(client);
    } catch (error) {
      broken = isConnectionError(error);
      throw broken ? new DatabaseUnavailable('The connection to the database was lost.', { cause: error }) : error;
    } finally {
      client.release(broken);
    }
  }
}

export async function inTransaction<T>(client: pg.PoolClient, task: () => Promise<T>): Promise<T> {
  await client.query('BEGIN');
  try {
    const result = await task();
    await client.query('COMMIT');
    return result;
  } catch (error) {
    // On a lost connection the rollback fails too, and the first error is the one that says why.
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function migrate(client: pg.PoolClient) {
  const files = (await readdir(MIGRATIONS)).filter(name => name.endsWith('.sql')).sort();
  await inTransaction(client, async () => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map(row => row.name));
    const unknown = [...applied].filter(name => !files.includes(name));
    if (unknown.length) throw new Error(`The database was changed by a newer version of GeoDraft (${unknown.join(', ')}). Update this copy first.`);
    for (const name of files) {
      if (applied.has(name)) continue;
      await client.query(await readFile(resolve(MIGRATIONS, name), 'utf-8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
    }
  });
}

/** Say what is wrong when the database is down, or when a request is refused, instead of a general server error. */
export function installErrorReplies(app: FastifyInstance) {
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof Refusal) return problem(reply, error.status, error.message);
    if (!(error instanceof DatabaseUnavailable)) throw error;
    request.log.error({ err: error.cause ?? error }, error.message);
    return problem(reply, 503, 'The database is not available. Start it with "pnpm db:start".');
  });
}
