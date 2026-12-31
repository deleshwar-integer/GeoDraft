import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { loadEnvironment } from '../../scripts/environment.mjs';
import { databaseUrl } from '../config.ts';

const TEST_DATABASE = 'geodraft_test';

/** The database server for tests, or null when none is running. Tests never touch the database `geodraft`. */
async function testServer(): Promise<string | null> {
  loadEnvironment();
  const client = new pg.Client({ connectionString: databaseUrl(), connectionTimeoutMillis: 3000 });
  try {
    await client.connect();
  } catch (error) {
    if (process.env.CI) throw error;
    console.warn('PostgreSQL is not running, so the database tests are SKIPPED. Start it with "pnpm db:start".');
    return null;
  }
  try {
    // Another test file may create it at the same moment.
    await client.query(`CREATE DATABASE ${TEST_DATABASE}`).catch(error => {
      if (!['42P04', '23505'].includes(error.code)) throw error;
    });
  } finally {
    await client.end();
  }
  const url = new URL(databaseUrl());
  url.pathname = `/${TEST_DATABASE}`;
  return url.href;
}

export const testServerUrl = await testServer();

/** An empty schema of its own for one test. */
export async function createTestSchema() {
  const name = `test_${randomBytes(8).toString('hex')}`;
  const run = async (sql: string) => {
    const client = new pg.Client({ connectionString: testServerUrl! });
    await client.connect();
    try {
      return await client.query(sql);
    } finally {
      await client.end();
    }
  };
  await run(`CREATE SCHEMA ${name}`);
  const url = new URL(testServerUrl!);
  url.searchParams.set('options', `-c search_path=${name}`);
  return { url: url.href, drop: () => run(`DROP SCHEMA ${name} CASCADE`) };
}
