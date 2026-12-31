import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { includesAccess, type EditingState } from '../../../../shared/projects/project-api';
import { askToEdit, readEditing, startEditing, stopEditing } from '../api/editing-api';

const POLL_MS = 10_000;
/** Without a click or key for this long, the drawing is free for others. The server uses the same time. */
const IDLE_MS = 10 * 60_000;

export interface EditingLock {
  /** Null until the server has answered. */
  state: EditingState | null;
  problem: string | null;
  takeOver(): Promise<void>;
  ask(): Promise<void>;
  /** Give the drawing to the person who asked for it. */
  handOver(): void;
}

/** Keeps the open drawing reserved for this person while they work on it, and follows who has it otherwise. */
export function useEditingLock(drawingId: string, enabled: boolean): EditingLock {
  const [state, setState] = useState<EditingState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const known = useRef<EditingState | null>(null);
  const open = enabled ? drawingId : '';
  const current = useRef(open);

  /** Use the answer, unless another drawing was opened meanwhile. */
  const update = useCallback(async (id: string, request: Promise<EditingState>) => {
    try {
      const reply = await request;
      if (current.current !== id) return;
      known.current = reply;
      setState(reply);
      setProblem(null);
    } catch (error) {
      if (current.current === id) setProblem(error instanceof Error ? error.message : String(error));
    }
  }, []);

  useEffect(() => {
    current.current = open;
    known.current = null;
    setState(null);
    setProblem(null);
    if (!open) return;
    let timer: ReturnType<typeof setTimeout>, stopped = false, lastUsed = Date.now(), polling = false;

    const poll = async () => {
      if (polling || stopped) return;
      polling = true;
      clearTimeout(timer);
      const state = known.current;
      const wants = !!state && includesAccess(state.access, 'editor') && Date.now() - lastUsed < IDLE_MS;
      await update(open, wants ? startEditing(open) : readEditing(open));
      polling = false;
      if (stopped) return;
      // The first answer only tells what this person may do. Whoever may edit then starts at once.
      const now = known.current;
      if (!state && now && includesAccess(now.access, 'editor')) return void poll();
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    const used = () => {
      const wasIdle = Date.now() - lastUsed >= IDLE_MS;
      lastUsed = Date.now();
      if (wasIdle) void poll();
    };
    const release = () => { if (known.current?.mine || known.current?.requestedBy) stopEditing(open); };
    void poll();
    window.addEventListener('pointerdown', used);
    window.addEventListener('keydown', used);
    window.addEventListener('pagehide', release);
    return () => {
      stopped = true;
      clearTimeout(timer);
      release();
      window.removeEventListener('pointerdown', used);
      window.removeEventListener('keydown', used);
      window.removeEventListener('pagehide', release);
    };
  }, [open, update]);

  const takeOver = useCallback(() => update(open, startEditing(open, true)), [open, update]);
  const ask = useCallback(() => update(open, askToEdit(open)), [open, update]);
  const handOver = useCallback(() => {
    stopEditing(open);
    const next = known.current && { ...known.current, editor: known.current.requestedBy, mine: false, requestedBy: null };
    known.current = next;
    setState(next);
  }, [open]);
  return useMemo(() => ({ state, problem, takeOver, ask, handOver }), [state, problem, takeOver, ask, handOver]);
}
