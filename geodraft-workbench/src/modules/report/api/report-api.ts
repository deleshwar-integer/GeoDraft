import { requestJson } from '../../../shared/lib/http';

/** What the Fastify route returns: the engine's two JSON files, untouched. Every field in them is optional to us. */
export interface RawRunReport {
  report: unknown;
  measurements: unknown | null;
}

export function getRunReport(id: string) {
  return requestJson<RawRunReport>('/api/runs/' + encodeURIComponent(id) + '/report');
}
