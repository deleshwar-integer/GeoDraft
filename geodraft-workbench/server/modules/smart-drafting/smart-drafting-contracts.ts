import type { EngineFile, EngineReply } from '../../http/engine-client.ts';

/** Questions about one saved run. The engine reads the run and never changes it. */
export const RUN_QUERIES = ['context', 'feedback'] as const;
export const RUN_TASKS = ['analyze', 'references', 'references/remove', 'feedback', 'verify-dxf'] as const;
export type RunQuery = typeof RUN_QUERIES[number];
export type RunTask = typeof RUN_TASKS[number];

export interface SmartDraftingEngine {
  read(runId: string, query: RunQuery): Promise<EngineReply>;
  run(runId: string, task: RunTask, body: object): Promise<EngineReply>;
  /** Analyse whole runs in the background. The body is `{ runs, settings?, types? }`. */
  startBatch(body: object): Promise<EngineReply>;
  batch(id: string): Promise<EngineReply>;
  cancelBatch(id: string): Promise<EngineReply>;
  batchReport(id: string): Promise<EngineFile>;
}
