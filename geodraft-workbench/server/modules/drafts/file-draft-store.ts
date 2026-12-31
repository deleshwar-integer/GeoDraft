import { mkdir, open, readFile, stat, truncate } from 'node:fs/promises';
import { revisionOf, type DraftDocument } from '../../../shared/draft/draft-document.ts';
import { applyTransactions, DraftConflict, type DraftTransaction } from '../../../shared/draft/draft-transactions.ts';
import type { RunArtifactStore } from '../runs/run-contracts.ts';
import type { DraftStore } from './draft-contracts.ts';
import { completeLines, journalPath, parseJournal, type Journal, type JournalEntry } from './draft-journal.ts';
import { extractedLines } from './extracted-lines.ts';
import { checkEditedLines } from './transaction-input.ts';

/** Drafts kept in memory, so that saving an edit does not read the whole journal again. */
const OPEN_DRAFTS = 4;

interface OpenDraft {
  document: DraftDocument;
  savedAt: string | null;
  lastOperation: string | null;
  operationIds: Set<string>;
}

/**
 * Drafts without a database (GEODRAFT_DRAFT_STORAGE=files). It has no projects and no copies of drawings.
 * One append-only journal per run: the engine's lines first, then every confirmed edit, one JSON document per line.
 * They are kept in the journal, so a draft does not depend on the run's files. If the journal is deleted while its
 * draft is open, the next one starts from the drawing at that moment.
 * This process is the only writer, and it handles the requests of a run one at a time, so that checking an edit
 * against the drawing and saving it are one step.
 */
export class FileDraftStore implements DraftStore {
  private readonly directory: string;
  private readonly artifacts: RunArtifactStore;
  private readonly drafts = new Map<string, OpenDraft>();
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(directory: string, artifacts: RunArtifactStore) {
    this.directory = directory;
    this.artifacts = artifacts;
  }

  read(runId: string, revision?: number) {
    return this.inTurn(runId, async () => {
      if (revision !== undefined) return this.readRevision(runId, revision);
      const draft = await this.startedDraft(runId);
      return {
        revision: draft ? revisionOf(draft.document) : 0,
        savedAt: draft?.savedAt ?? null,
        reverted: draft?.lastOperation === 'revert',
        document: draft?.document ?? null,
      };
    });
  }

  save(runId: string, transactions: DraftTransaction[]) {
    return this.inTurn(runId, async () => {
      const draft = await this.startedDraft(runId) ?? await this.newDraft(runId);
      if (!draft) return null;
      const fresh = transactions.filter(({ operationId }) => !draft.operationIds.has(operationId));
      const reply = (current: OpenDraft) => ({
        revision: revisionOf(current.document),
        savedAt: current.savedAt,
        acknowledged: transactions.map(({ operationId }) => operationId).filter(id => current.operationIds.has(id)),
      });
      if (!fresh.length) return reply(draft);

      let document: DraftDocument;
      try {
        document = applyTransactions(draft.document, fresh);
        checkEditedLines(document, fresh);
      } catch (error) {
        if (error instanceof DraftConflict) return { ...reply(draft), conflict: error.message };
        throw error;
      }
      const savedAt = new Date().toISOString();
      await this.append(runId, [
        ...(await this.hasJournal(runId) ? [] : [{ base: draft.document }]),
        ...fresh.map((transaction): JournalEntry => ({ savedAt, transaction })),
      ]);
      const saved: OpenDraft = {
        document,
        savedAt,
        lastOperation: fresh.at(-1)!.operation,
        operationIds: new Set([...draft.operationIds, ...fresh.map(({ operationId }) => operationId)]),
      };
      this.remember(runId, saved);
      return reply(saved);
    });
  }

  /** Run tasks for one draft after each other. */
  private inTurn<T>(runId: string, task: () => Promise<T>): Promise<T> {
    const turn = (this.queues.get(runId) ?? Promise.resolve()).then(task, task);
    this.queues.set(runId, turn);
    const leave = () => {
      if (this.queues.get(runId) === turn) this.queues.delete(runId);
    };
    turn.then(leave, leave);
    return turn;
  }

  /** A draft nobody has edited yet. Not kept in memory: until the first edit, the run's files are what counts. */
  private async newDraft(runId: string): Promise<OpenDraft | null> {
    const document = await extractedLines(this.artifacts, runId);
    return document && { document, savedAt: null, lastOperation: null, operationIds: new Set() };
  }

  private async startedDraft(runId: string): Promise<OpenDraft | null> {
    const open = this.drafts.get(runId);
    if (open) {
      this.remember(runId, open);
      return open;
    }
    const journal = await this.readJournal(runId);
    if (!journal) return null;
    const last = journal.entries.at(-1);
    const draft: OpenDraft = {
      document: applyTransactions(journal.base, journal.entries.map(({ transaction }) => transaction)),
      savedAt: last?.savedAt ?? null,
      lastOperation: last?.transaction.operation ?? null,
      operationIds: new Set(journal.entries.map(({ transaction }) => transaction.operationId)),
    };
    this.remember(runId, draft);
    return draft;
  }

  private remember(runId: string, draft: OpenDraft) {
    this.drafts.delete(runId);
    this.drafts.set(runId, draft);
    const [oldest] = this.drafts.keys();
    if (this.drafts.size > OPEN_DRAFTS) this.drafts.delete(oldest);
  }

  private async readRevision(runId: string, revision: number) {
    const journal = await this.readJournal(runId);
    const base = journal?.base ?? await extractedLines(this.artifacts, runId);
    if (!base) return null;
    const count = revision - revisionOf(base);
    const entries = journal?.entries.slice(0, Math.max(0, count)) ?? [];
    if (entries.length !== count) return null;
    return {
      revision,
      savedAt: entries.at(-1)?.savedAt ?? null,
      reverted: entries.at(-1)?.transaction.operation === 'revert',
      document: applyTransactions(base, entries.map(({ transaction }) => transaction)),
    };
  }

  /** False for an empty file too: that is all a first write leaves when it was cut short. */
  private hasJournal(runId: string) {
    return stat(this.path(runId)).then(({ size }) => size > 0, () => false);
  }

  private path(runId: string) {
    return journalPath(this.directory, runId);
  }

  private async readJournal(runId: string): Promise<Journal | null> {
    let text: string;
    try {
      text = await readFile(this.path(runId), 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    // A write that was cut short was never acknowledged. Remove it, so the next one starts on a line of its own.
    const complete = completeLines(text);
    if (complete.length < text.length) await truncate(this.path(runId), Buffer.byteLength(complete));
    return parseJournal(complete);
  }

  private async append(runId: string, records: object[]) {
    try {
      await mkdir(this.directory, { recursive: true });
      const file = await open(this.path(runId), 'a');
      try {
        await file.appendFile(records.map(record => JSON.stringify(record) + '\n').join(''));
        await file.sync();
      } finally {
        await file.close();
      }
    } catch (error) {
      // How much was written is unknown, so the next request reads the journal again.
      this.drafts.delete(runId);
      throw error;
    }
  }
}
