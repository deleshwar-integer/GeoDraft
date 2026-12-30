import { resolve } from 'node:path';

const projectRoot = resolve(import.meta.dirname, '..');

export interface ServerConfig {
  listen: { host: string; port: number };
  engineUrl: URL;
  runsDirectory: string;
  /** Where the workbench keeps the confirmed edits of each run. */
  draftsDirectory: string;
  /** SQLite file with the administrator's settings. */
  settingsFile: string;
  /** Smart Drafting can be switched off with GEODRAFT_SMART_DRAFTING=off. The engine reads the same variable. */
  smartDrafting: boolean;
  webOrigin?: URL;
  webDirectory?: string;
}

export function readServerConfig(env = process.env, args = process.argv.slice(2)): ServerConfig {
  const webOrigin = env.GEODRAFT_WEB_ORIGIN ? new URL(env.GEODRAFT_WEB_ORIGIN) : undefined;
  if (webOrigin && !['http:', 'https:'].includes(webOrigin.protocol)) {
    throw new Error('GEODRAFT_WEB_ORIGIN must be an HTTP or HTTPS origin.');
  }
  return {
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
