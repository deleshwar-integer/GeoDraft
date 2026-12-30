import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ToolAccessStore } from './tool-access-contracts.ts';

/** Who a setting applies to. There are no roles yet, so everything is saved for everyone. A role becomes another scope. */
const EVERYONE = 'all';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tool_access (
    scope TEXT NOT NULL,
    tool TEXT NOT NULL,
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope, tool)
  ) STRICT, WITHOUT ROWID`;

/** The administrator's settings in one SQLite file. It is opened on first use, so a bad file does not stop the rest of the workbench. */
export class SqliteToolAccess implements ToolAccessStore {
  private readonly file: string;
  private database: DatabaseSync | null = null;

  constructor(file: string) {
    this.file = file;
  }

  chosen() {
    return Object.fromEntries(this.open().prepare('SELECT tool, enabled FROM tool_access WHERE scope = ? ORDER BY tool').all(EVERYONE).map(row => [String(row.tool), row.enabled === 1]));
  }

  save(changes: ReadonlyMap<string, boolean>) {
    const database = this.open(), now = new Date().toISOString();
    const write = database.prepare(`INSERT INTO tool_access (scope, tool, enabled, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (scope, tool) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`);
    database.exec('BEGIN IMMEDIATE');
    try {
      for (const [tool, enabled] of changes) write.run(EVERYONE, tool, enabled ? 1 : 0, now);
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }

  close() {
    this.database?.close();
    this.database = null;
  }

  private open() {
    if (this.database) return this.database;
    mkdirSync(dirname(this.file), { recursive: true });
    const database = new DatabaseSync(this.file, { timeout: 2000 });
    try {
      database.exec(SCHEMA);
    } catch (error) {
      database.close();
      throw error;
    }
    this.database = database;
    return database;
  }
}
