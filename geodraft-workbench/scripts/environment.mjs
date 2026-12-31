import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const file = resolve(import.meta.dirname, '../.env');

/** Read .env, when there is one. Variables that are set already win. */
export function loadEnvironment() {
  if (existsSync(file)) process.loadEnvFile(file);
}

/** Write .env with a random database password, unless it exists. */
export function createEnvironment() {
  if (existsSync(file)) return;
  const example = readFileSync(resolve(import.meta.dirname, '../.env.example'), 'utf-8');
  writeFileSync(file, example.replace(/^GEODRAFT_DB_PASSWORD=.*$/m, `GEODRAFT_DB_PASSWORD=${randomBytes(18).toString('base64url')}`), { mode: 0o600 });
}
