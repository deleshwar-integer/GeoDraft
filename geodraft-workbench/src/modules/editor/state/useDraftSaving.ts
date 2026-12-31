import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch } from 'react';
import { ApiError } from '../../../shared/lib/http';
import { readSavedDraft, restoreDrawing, saveTransactions } from '../api/draft-api';
import { clearWholeDraft, forgetUnsent, keepUnsent } from '../lib/draft-storage';
import { revisionOf } from '../../../../shared/draft/draft-document';
import type { EditorAction, EditorState } from './editor-reducer';
import { openDraft } from './open-draft';

/** Edits made in quick succession go out together. */
const SAVE_DELAY_MS = 500;
const LONGEST_RETRY_MS = 30_000;

export interface DraftSaving {
  status: 'opening' | 'saved' | 'unsaved' | 'saving' | 'conflict';
  /** Why the last request failed. It is tried again by itself. */
  problem: string | null;
  /** False when this browser could not keep the unsent edits either, so leaving the page loses them. */
  kept: boolean;
  /** Edits from an earlier session are in this browser but fit on no drawing the server has. */
  unusable: boolean;
  /** Why edits from an earlier session wait in this browser. */
  held: string | null;
  /** Show the saved drawing again, after someone else changed it. */
  refresh(): Promise<void>;
  saveNow(): void;
  /** After a conflict: drop this window's unsent edits and show the saved drawing. */
  takeSaved(): Promise<void>;
  /** After a conflict: save this window's drawing over the saved one. */
  keepMine(): Promise<void>;
  /** Go back to the lines the engine extracted. */
  revertToExtracted(): Promise<void>;
  /** Go back to a checkpoint, or to the extracted lines with null. Throws when that is not possible. */
  restore(checkpoint: string | null): Promise<void>;
  /** The server is putting an older version back, so an edit made now would be lost. */
  restoring: boolean;
  /** The revision of the drawing in this window, with the edits that are not saved yet. */
  revision: number;
}

const retryDelay = (failures: number) => Math.min(LONGEST_RETRY_MS, 1000 * 2 ** (failures - 1));
const newSession = () => Array.from(crypto.getRandomValues(new Uint32Array(2)), part => part.toString(36)).join('');
const reason = (error: unknown) => error instanceof ApiError ? error.message : 'The server did not answer.';
/** Leaflet marks the page while anything on the map is dragged. */
const isDragging = () => document.body.classList.contains('leaflet-dragging');

/**
 * Opens the saved lines of a drawing and keeps it up to date. Only confirmed edits are sent, as small records of what
 * changed, one request at a time and never during a drag. An edit counts as saved once the server acknowledges it.
 */
export function useDraftSaving(drawingId: string, state: EditorState, dispatch: Dispatch<EditorAction>, hasCheckpoints: boolean): DraftSaving {
  const { drawingId: openRun, session, pending } = state;
  const [conflict, setConflict] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [failures, setFailures] = useState(0);
  const [sending, setSending] = useState(false);
  const [urgent, setUrgent] = useState(false);
  const [kept, setKept] = useState(true);
  const [unusable, setUnusable] = useState(false);
  const [held, setHeld] = useState<string | null>(null);
  const [opened, setOpened] = useState(0);
  const [restoring, setRestoring] = useState(false);
  const currentSession = useRef('');

  useEffect(() => {
    const opening = newSession();
    currentSession.current = opening;
    let retry: ReturnType<typeof setTimeout>;
    dispatch({ type: 'begin', drawingId: null, draft: null });
    setConflict(false);
    setProblem(null);
    setFailures(0);
    setUnusable(false);
    setHeld(null);

    async function open(attempt: number) {
      try {
        const opened = await openDraft(drawingId, opening);
        if (currentSession.current !== opening) return;
        if (opened.takenOver.length && keepUnsent(drawingId, opening, opened.pending)) opened.takenOver.forEach(forgetUnsent);
        dispatch({ type: 'begin', drawingId, session: opening, draft: opened.draft, pending: opened.pending });
        setConflict(opened.conflict);
        setUnusable(opened.unusable);
        setHeld(opened.held);
        setProblem(null);
      } catch (error) {
        if (currentSession.current !== opening) return;
        setProblem(reason(error));
        retry = setTimeout(() => void open(attempt + 1), retryDelay(attempt));
      }
    }
    if (drawingId) void open(1);
    return () => {
      currentSession.current = '';
      clearTimeout(retry);
    };
  }, [drawingId, opened, dispatch]);

  useEffect(() => {
    if (openRun) setKept(keepUnsent(openRun, session, pending));
  }, [openRun, session, pending]);

  const send = useCallback(async () => {
    if (!openRun) return;
    setSending(true);
    setUrgent(false);
    try {
      const reply = await saveTransactions(openRun, pending);
      dispatch({ type: 'acknowledge', drawingId: openRun, operationIds: reply.acknowledged });
      if (!reply.conflict) clearWholeDraft(openRun);
      if (currentSession.current !== session) return;
      setConflict(reply.conflict);
      setProblem(null);
      setFailures(0);
    } catch (error) {
      if (currentSession.current !== session) return;
      setProblem(reason(error));
      setFailures(count => count + 1);
    } finally {
      setSending(false);
    }
  }, [openRun, session, pending, dispatch]);

  useEffect(() => {
    if (!openRun || !pending.length || conflict || sending) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = (delay: number) => {
      timer = setTimeout(() => isDragging() ? wait(SAVE_DELAY_MS) : void send(), delay);
    };
    wait(urgent ? 0 : failures ? retryDelay(failures) : SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [openRun, pending, conflict, sending, failures, urgent, send]);

  /** Run something the engineer asked for, and say why when it fails. */
  const attempt = useCallback(async (task: (run: string) => Promise<void>) => {
    if (!openRun) return;
    try {
      await task(openRun);
      setProblem(null);
    } catch (error) {
      setProblem(reason(error));
    }
  }, [openRun]);

  const saveNow = useCallback(() => setUrgent(true), []);

  const takeSaved = useCallback(() => attempt(async run => {
    const { document, savedAt } = await readSavedDraft(run);
    if (currentSession.current !== session) return;
    keepUnsent(run, session, []);
    clearWholeDraft(run);
    currentSession.current = newSession();
    dispatch({ type: 'begin', drawingId: run, session: currentSession.current, draft: document && { doc: document, savedAt } });
    setConflict(false);
  }), [attempt, session, dispatch]);

  const showSaved = useCallback(async (run: string) => {
    const { document, savedAt, reverted } = await readSavedDraft(run);
    if (currentSession.current !== session) return;
    currentSession.current = newSession();
    dispatch({ type: 'begin', drawingId: run, session: currentSession.current, draft: document && { doc: document, savedAt: reverted ? null : savedAt } });
  }, [session, dispatch]);

  const refresh = useCallback(async () => {
    // The kept edits may be welcome now, so open the drawing as if for the first time.
    if (held) return setOpened(count => count + 1);
    return attempt(showSaved);
  }, [attempt, held, showSaved]);

  const settled = !!openRun && !pending.length && !conflict && !sending;
  const restore = useCallback(async (checkpoint: string | null) => {
    if (!settled || !openRun) throw new ApiError('Your latest edits are not saved yet. Try again in a moment.', 409);
    setRestoring(true);
    try {
      const { changed } = await restoreDrawing(openRun, checkpoint);
      // It is restored even if this fails. The window then notices that it is behind and reads the drawing again.
      if (changed) await showSaved(openRun).catch(() => {});
    } finally {
      setRestoring(false);
    }
  }, [settled, openRun, showSaved]);

  const keepMine = useCallback(() => attempt(async run => {
    const document = (await readSavedDraft(run)).document ?? (await readSavedDraft(run, 0)).document;
    if (currentSession.current !== session || !document) return;
    dispatch({ type: 'save-over', saved: document });
    setConflict(false);
  }), [attempt, session, dispatch]);

  const revertToExtracted = useCallback(() => attempt(async run => {
    if (hasCheckpoints) return restore(null);
    const { document } = await readSavedDraft(run, 0);
    if (currentSession.current === session && document) dispatch({ type: 'revert', extracted: document });
  }), [attempt, hasCheckpoints, restore, session, dispatch]);

  const revision = revisionOf(state.doc);
  const status = !openRun ? 'opening' : conflict ? 'conflict' : sending ? 'saving' : pending.length ? 'unsaved' : 'saved';
  return useMemo(() => ({ status, problem, kept, unusable, held, refresh, saveNow, takeSaved, keepMine, revertToExtracted, restore, restoring, revision }),
    [status, problem, kept, unusable, held, refresh, saveNow, takeSaved, keepMine, revertToExtracted, restore, restoring, revision]);
}
