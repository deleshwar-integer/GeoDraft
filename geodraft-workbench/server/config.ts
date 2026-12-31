import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');

export interface ServerConfig {
  listen: { host: string; port: number };
  engineUrl: URL;
  runsDirectory: string;
  /** Where confirmed edits are kept: in PostgreSQL, or in one file per run as before there was a database. */
  draftStorage: 'postgres' | 'files';
  databaseUrl: string;
  /** Drafts kept as files. With PostgreSQL they are copied into the database once and only read. */
  draftsDirectory: string;
  /** SQLite file with the administrator's settings. */
  settingsFile: string;
  /** Smart Drafting can be switched off with GEODRAFT_SMART_DRAFTING=off. The engine reads the same variable. */
  smartDrafting: boolean;
  webOrigin?: URL;
  webDirectory?: string;
}

/** The server named by DATABASE_URL, or else the one in compose.yaml. */
export function databaseUrl(env = process.env) {
  return env.DATABASE_URL
    || `postgres://geodraft:${encodeURIComponent(env.GEODRAFT_DB_PASSWORD ?? '')}@127.0.0.1:${env.GEODRAFT_DB_PORT || 5434}/geodraft`;
}

export function readServerConfig(env = process.env, args = process.argv.slice(2)): ServerConfig {
  const webOrigin = env.GEODRAFT_WEB_ORIGIN ? new URL(env.GEODRAFT_WEB_ORIGIN) : undefined;
  if (webOrigin && !['http:', 'https:'].includes(webOrigin.protocol)) {
    throw new Error('GEODRAFT_WEB_ORIGIN must be an HTTP or HTTPS origin.');
  }
  const draftStorage = env.GEODRAFT_DRAFT_STORAGE || 'postgres';
  if (draftStorage !== 'postgres' && draftStorage !== 'files') throw new Error('GEODRAFT_DRAFT_STORAGE must be postgres or files.');
  return {
    draftStorage,
    databaseUrl: databaseUrl(env),
    listen: {
      host: env.GEODRAFT_API_HOST || '127.0.0.1',
      port: Number(env.GEODRAFT_API_PORT || 4173),
    },
    engineUrl: new URL(env.GEODRAFT_ENGINE || 'http://127.0.0.1:8000'),
    runsDirectory: resolve(env.GEODRAFT_RUNS || resolve(projectRoot, '../automation_tool/output/web_runs')),
    draftsDirectory: resolve(env.GEODRAFT_DRAFTS || resolve(projectRoot, '../automation_tool/output/geodraft_drafts')),
    settingsFile: resolve(env.GEODRAFT_SETTINGS || resolve(projectRoot, '../automation_tool/output/geodraft_settings.sqlite')),
    smartDrafting: !['off', '0', 'false', 'no'].includes((env.GEODRAFT_SMART_DRAFTING ?? '').trim().toLowerCase()),
    webOrigin,
    webDirectory: args.includes('--api-only') ? undefined : resolve(projectRoot, 'dist'),
  };
}
