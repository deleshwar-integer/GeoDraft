import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { Checkpoint } from '../../../../shared/draft/checkpoint-api';
import { includesAccess } from '../../../../shared/projects/project-api';
import { useEditing, useEditor, usePreview } from '../../editor';
import { useProjects } from '../../projects';
import { useRun } from '../../run';
import { getCheckpointDocument, getCheckpoints } from '../api/checkpoints-api';

type CheckpointDialog = { kind: 'make' } | { kind: 'restore'; checkpoint: Checkpoint };

interface CheckpointsContextValue {
  /** False without a database, or while no drawing is open. */
  available: boolean;
  /** Newest first. Null until they are loaded. */
  checkpoints: Checkpoint[] | null;
  problem: string | null;
  reload(): Promise<void>;
  mayMake: boolean;
  /** Only the person who is editing the drawing can change it, and restoring does. */
  mayRestore: boolean;
  /** Look at a checkpoint on the map. The drawing stays as it is. Returns whether it is shown. */
  look(checkpoint: Checkpoint): Promise<boolean>;
  dialog: CheckpointDialog | null;
  openDialog(dialog: CheckpointDialog | null): void;
}

const CheckpointsContext = createContext<CheckpointsContextValue | null>(null);

export function CheckpointsProvider({ children }: { children: ReactNode }) {
  const { drawingId } = useRun(), { available: hasDatabase } = useProjects(), { state: { session } } = useEditor();
  const { state: editing, mayChange } = useEditing(), { preview, show } = usePreview();
  const available = hasDatabase && !!drawingId;
  const [loaded, setLoaded] = useState<{ drawingId: string; checkpoints: Checkpoint[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null), [dialog, openDialog] = useState<CheckpointDialog | null>(null);

  const attempt = useCallback(async (task: () => Promise<void>) => {
    try {
      await task();
      setProblem(null);
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return false;
    }
  }, []);
  const reload = useCallback(async () => {
    if (available) await attempt(async () => setLoaded({ drawingId, checkpoints: await getCheckpoints(drawingId) }));
  }, [available, drawingId, attempt]);
  // A session starts when the saved drawing is read again, for example after a restore or when someone else changed it.
  useEffect(() => { void reload(); }, [reload, session]);
  useEffect(() => { openDialog(null); }, [drawingId]);

  const look = useCallback((checkpoint: Checkpoint) => attempt(async () => {
    const { document, sections } = await getCheckpointDocument(drawingId, checkpoint.id);
    show({ drawingId, checkpoint, doc: document, sections });
  }), [drawingId, attempt, show]);

  const checkpoints = loaded?.drawingId === drawingId ? loaded.checkpoints : null;
  const mayMake = available && !preview && !!editing && includesAccess(editing.access, 'editor');
  const mayRestore = available && mayChange;
  const value = useMemo(() => ({ available, checkpoints, problem, reload, mayMake, mayRestore, look, dialog, openDialog }),
    [available, checkpoints, problem, reload, mayMake, mayRestore, look, dialog]);
  return <CheckpointsContext.Provider value={value}>{children}</CheckpointsContext.Provider>;
}

export function useCheckpoints() {
  const value = useContext(CheckpointsContext);
  if (!value) throw new Error('useCheckpoints must be used inside CheckpointsProvider.');
  return value;
}
