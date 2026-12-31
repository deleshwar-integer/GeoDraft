// The workbench database: node scripts/db.mjs start | stop | backup [file] | restore <file> | export-drafts <folder> | make-admin <email> <name>
import { spawnSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { attachmentsDirectory, databaseUrl } from '../server/config.ts';
import { Database } from '../server/database/database.ts';
import { makeAdmin } from '../server/modules/auth/people-store.ts';
import { journalPath, journalText } from '../server/modules/drafts/draft-journal.ts';
import { readJournal } from '../server/modules/drafts/postgres-draft-store.ts';
import { createEnvironment, loadEnvironment } from './environment.mjs';

const root = resolve(import.meta.dirname, '..');
const backups = resolve(root, '../automation_tool/output/backups');

function compose(args, stdio = 'inherit') {
  const { status, error } = spawnSync('docker', ['compose', ...args], { cwd: root, stdio });
  if (error || status !== 0) {
    throw new Error(`"docker compose ${args[0]}" failed. Start Docker Desktop, or set DATABASE_URL in geodraft-workbench/.env to another PostgreSQL 17 server.`);
  }
}

function requireCompose(tool) {
  if (process.env.DATABASE_URL) throw new Error(`DATABASE_URL points to a server of your own. Use ${tool} on that server.`);
}

/** Files that people added are kept beside the dump. */
const filesOf = dump => `${dump}.files`;

function backup(target) {
  requireCompose('pg_dump');
  const file = resolve(target ?? resolve(backups, `geodraft-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`));
  if (existsSync(file)) throw new Error(`${file} already exists.`);
  mkdirSync(dirname(file), { recursive: true });
  // Written under another name first, so that a backup that failed halfway is never taken for a good one.
  const partial = `${file}.partial`;
  const output = openSync(partial, 'w');
  try {
    compose(['exec', '-T', 'postgres', 'pg_dump', '--username=geodraft', '--format=custom', 'geodraft'], ['ignore', output, 'inherit']);
  } catch (error) {
    closeSync(output);
    rmSync(partial, { force: true });
    throw error;
  }
  closeSync(output);
  // After the dump, so that no file it names is missing.
  if (existsSync(attachmentsDirectory())) cpSync(attachmentsDirectory(), filesOf(file), { recursive: true });
  renameSync(partial, file);
  console.log(`Backup: ${file} (${Math.ceil(statSync(file).size / 1024)} KB)`);
}

function restore(source) {
  requireCompose('pg_restore');
  if (!source || !existsSync(source)) throw new Error('Name the backup file to restore.');
  console.log('Saving the present database first.');
  backup();
  const input = openSync(resolve(source), 'r');
  try {
    compose(['exec', '-T', 'postgres', 'pg_restore', '--username=geodraft', '--dbname=geodraft', '--clean', '--if-exists', '--single-transaction'], [input, 'inherit', 'inherit']);
  } finally {
    closeSync(input);
  }
  // A file never changes under its id, so one that is still there is left alone.
  if (existsSync(filesOf(resolve(source)))) cpSync(filesOf(resolve(source)), attachmentsDirectory(), { recursive: true, force: false });
  console.log('Restored. Restart the workbench server.');
}

/** Drawings as files again, for GEODRAFT_DRAFT_STORAGE=files. Copies of a drawing are written too, but only the first drawing of a run opens from a file. */
async function exportDrafts(folder) {
  if (!folder) throw new Error('Name a folder to write the drafts to.');
  mkdirSync(resolve(folder), { recursive: true });
  const database = new Database(databaseUrl());
  try {
    await database.use(async client => {
      const { rows } = await client.query('SELECT id, revision FROM drawings ORDER BY id');
      for (const { id, revision } of rows) {
        const journal = await readJournal(client, id, revision);
        // "wx": never overwrite a draft that is there.
        if (journal) writeFileSync(journalPath(resolve(folder), id), journalText(journal), { flag: 'wx' });
      }
      console.log(`Wrote the edited drawings to ${resolve(folder)}`);
    });
  } finally {
    await database.close();
  }
}

/** The first admin gets in this way. Later ones are chosen on the Admin page. */
async function admin(email, name) {
  if (!email?.includes('@') || !name) throw new Error('Use: pnpm auth:admin <email> "<name>"');
  const database = new Database(databaseUrl());
  try {
    await database.transaction(client => makeAdmin(client, email, name));
    console.log(`${email} is an admin and can sign in with Microsoft.`);
  } finally {
    await database.close();
  }
}

const [command, argument, extra] = process.argv.slice(2);
try {
  if (command === 'start') createEnvironment();
  loadEnvironment();
  if (command === 'start') {
    if (process.env.DATABASE_URL) console.log('DATABASE_URL is set, so the database in compose.yaml is not started.');
    else compose(['up', '--detach', '--wait']);
  } else if (command === 'stop') compose(['stop']);
  else if (command === 'backup') backup(argument);
  else if (command === 'restore') restore(argument);
  else if (command === 'make-admin') await admin(argument, extra);
  else if (command === 'export-drafts') await exportDrafts(argument);
  else throw new Error('Use: start | stop | backup [file] | restore <file> | export-drafts <folder> | make-admin <email> <name>');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
