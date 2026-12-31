import { resolve } from 'node:path';
import type { MicrosoftSettings } from './modules/auth/microsoft-login.ts';

const projectRoot = resolve(import.meta.dirname, '..');

export interface ServerConfig {
  listen: { host: string; port: number };
  engineUrl: URL;
  runsDirectory: string;
  /** Where confirmed edits are kept: in PostgreSQL, or in one file per run as before there was a database. */
  draftStorage: 'postgres' | 'files';
  databaseUrl: string;
  /** Who can sign in. Null means a choice of test users, for a server that only this PC can reach. */
  microsoft: MicrosoftSettings | null;
  /** Drafts kept as files. With PostgreSQL they are copied into the database once and only read. */
  draftsDirectory: string;
  /** Screenshots and other files that people add to projects. */
  attachmentsDirectory: string;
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

export const attachmentsDirectory = (env = process.env) => resolve(env.GEODRAFT_ATTACHMENTS || resolve(projectRoot, '../automation_tool/output/attachments'));

function microsoftSettings(env: NodeJS.ProcessEnv): MicrosoftSettings | null {
  const { GEODRAFT_MICROSOFT_TENANT: tenant, GEODRAFT_MICROSOFT_CLIENT_ID: clientId, GEODRAFT_MICROSOFT_CLIENT_SECRET: clientSecret } = env;
  if (!tenant && !clientId && !clientSecret) return null;
  if (!tenant || !clientId || !clientSecret) throw new Error('Microsoft sign-in needs GEODRAFT_MICROSOFT_TENANT, GEODRAFT_MICROSOFT_CLIENT_ID and GEODRAFT_MICROSOFT_CLIENT_SECRET.');
  // "common" and the like would let accounts of every company in.
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tenant)) throw new Error('GEODRAFT_MICROSOFT_TENANT must be the directory (tenant) ID of the company.');
  return { issuer: new URL(`https://login.microsoftonline.com/${tenant}/v2.0`), clientId, clientSecret };
}

export function readServerConfig(env = process.env, args = process.argv.slice(2)): ServerConfig {
  const webOrigin = env.GEODRAFT_WEB_ORIGIN ? new URL(env.GEODRAFT_WEB_ORIGIN) : undefined;
  if (webOrigin && !['http:', 'https:'].includes(webOrigin.protocol)) {
    throw new Error('GEODRAFT_WEB_ORIGIN must be an HTTP or HTTPS origin.');
  }
  const draftStorage = env.GEODRAFT_DRAFT_STORAGE || 'postgres';
  if (draftStorage !== 'postgres' && draftStorage !== 'files') throw new Error('GEODRAFT_DRAFT_STORAGE must be postgres or files.');
  const listen = { host: env.GEODRAFT_API_HOST || '127.0.0.1', port: Number(env.GEODRAFT_API_PORT || 4173) };
  const microsoft = microsoftSettings(env);
  if (microsoft && draftStorage === 'files') throw new Error('Login needs the database. Remove GEODRAFT_DRAFT_STORAGE=files.');
  const local = (host: string) => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host);
  if (!microsoft && !(local(listen.host) && (!webOrigin || local(webOrigin.hostname)))) {
    throw new Error('Others could reach this server, so it needs Microsoft sign-in. Set GEODRAFT_MICROSOFT_TENANT, GEODRAFT_MICROSOFT_CLIENT_ID and GEODRAFT_MICROSOFT_CLIENT_SECRET.');
  }
  return {
    microsoft,
    draftStorage,
    databaseUrl: databaseUrl(env),
    listen,
    engineUrl: new URL(env.GEODRAFT_ENGINE || 'http://127.0.0.1:8000'),
    runsDirectory: resolve(env.GEODRAFT_RUNS || resolve(projectRoot, '../automation_tool/output/web_runs')),
    draftsDirectory: resolve(env.GEODRAFT_DRAFTS || resolve(projectRoot, '../automation_tool/output/geodraft_drafts')),
    attachmentsDirectory: attachmentsDirectory(env),
    settingsFile: resolve(env.GEODRAFT_SETTINGS || resolve(projectRoot, '../automation_tool/output/geodraft_settings.sqlite')),
    smartDrafting: !['off', '0', 'false', 'no'].includes((env.GEODRAFT_SMART_DRAFTING ?? '').trim().toLowerCase()),
    webOrigin,
    webDirectory: args.includes('--api-only') ? undefined : resolve(projectRoot, 'dist'),
  };
}
