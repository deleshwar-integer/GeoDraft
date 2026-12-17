import type { EngineClient } from '../../http/engine-client.ts';
import type { RunQuery, RunTask, SmartDraftingEngine } from './smart-drafting-contracts.ts';

/** A large DA takes longer than a normal request, and so does writing its DXF. */
const ANALYSIS_TIMEOUT_MS = 180_000;

export class HttpSmartDraftingEngine implements SmartDraftingEngine {
  private readonly client: EngineClient;

  constructor(client: EngineClient) {
    this.client = client;
  }

  read(runId: string, query: RunQuery) {
    return this.client.text(`/api/runs/${runId}/drafting/${query}`);
  }

  run(runId: string, task: RunTask, body: object) {
    return this.client.postJson(`/api/runs/${runId}/drafting/${task}`, body, ANALYSIS_TIMEOUT_MS);
  }

  startBatch(body: object) {
    return this.client.postJson('/api/drafting/batch', body);
  }

  batch(id: string) {
    return this.client.text(`/api/drafting/batch/${id}`);
  }

  cancelBatch(id: string) {
    return this.client.postJson(`/api/drafting/batch/${id}/cancel`, {});
  }

  batchReport(id: string) {
    return this.client.file(`/api/drafting/batch/${id}/report.csv`);
  }
}
