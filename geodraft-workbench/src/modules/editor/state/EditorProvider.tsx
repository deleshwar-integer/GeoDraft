import { createContext, useContext, useEffect, useMemo, useReducer, useState, type Dispatch, type ReactNode } from 'react';
import type { Checkpoint } from '../../../../shared/draft/checkpoint-api';
import { revisionOf, type DraftDocument } from '../../../../shared/draft/draft-document';
import type { Section } from '../../../../shared/sections/section-api';
import { useAuth } from '../../auth';
import { layerKey, useLayers } from '../../layers';
import { useRun } from '../../run';
import { keepUnsentFor } from '../lib/draft-storage';
import { isEditableLayer } from '../lib/types';
import { editorReducer, initialEditorState, type EditorAction, type EditorState } from './editor-reducer';
import { useEditingLock, type EditingLock } from './useEditingLock';
import { useDraftSaving, type DraftSaving } from './useDraftSaving';

interface EditorContextValue {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
}

const EditorContext = createContext<EditorContextValue | null>(null);
/** Apart from the editor itself, so that saving does not render everything that edits. */
const EditingContext = createContext<(EditingLock & { wanted: boolean; mayChange: boolean }) | null>(null);
const SavingContext = createContext<DraftSaving | null>(null);

/** An earlier version on screen in place of the drawing. */
export interface CheckpointPreview {
  drawingId: string;
  checkpoint: Checkpoint;
  doc: DraftDocument;
  /** Null when the checkpoint is from before there were sections. */
  sections: Section[] | null;
}
const PreviewContext = createContext<{ preview: CheckpointPreview | null; show(preview: CheckpointPreview | null): void } | null>(null);

export function EditorProvider({ children }: { children: ReactNode }) {
  const { drawingId, runId } = useRun();
  const { runId: layersRunId, layers } = useLayers();
  const [state, dispatch] = useReducer(editorReducer, initialEditorState);
  const { user, login } = useAuth();
  keepUnsentFor(login === 'off' ? '' : user.id);
  const saving = useDraftSaving(drawingId, state, dispatch, login !== 'off');

  const lock = useEditingLock(drawingId, login !== 'off');
  const wanted = !!drawingId && login !== 'off';
  // Someone else may have changed the drawing since it was opened here. It is editable once this window has caught up.
  const opened = !!drawingId && state.drawingId === drawingId;
  const behind = opened && !!lock.state && !state.pending.length && lock.state.revision > revisionOf(state.doc)
    && saving.status === 'saved';
  const { refresh } = saving, revision = lock.state?.revision;
  useEffect(() => { if (behind) void refresh(); }, [behind, revision, refresh]);
  const mine = !!lock.state?.mine, { held } = saving;
  useEffect(() => { if (mine && held) void refresh(); }, [mine, held, refresh]);
  const mayChange = !wanted || (mine && !behind);
  const [chosen, show] = useState<CheckpointPreview | null>(null);
  const preview = opened && chosen?.drawingId === drawingId ? chosen : null;
  const readOnly = !mayChange || saving.restoring || !!preview;
  useEffect(() => { dispatch({ type: 'set-read-only', readOnly }); }, [readOnly]);

  // Hand each editable layer to the editor once its data arrives, unless the saved draft already covers it.
  useEffect(() => {
    if (!runId || layersRunId !== runId || state.drawingId !== drawingId) return;
    for (const { entry, data } of layers) {
      const layer = layerKey(entry.name);
      if (data && isEditableLayer(layer) && !state.doc.layers.includes(layer)) dispatch({ type: 'load-layer', layer, data });
    }
  }, [drawingId, runId, layersRunId, layers, state.drawingId, state.doc.layers]);

  const editing = useMemo(() => ({ ...lock, wanted, mayChange }), [lock, wanted, mayChange]);
  // Everything that shows the drawing shows the preview. Saving goes on with the drawing itself.
  const shown = useMemo(() => preview ? { ...initialEditorState, drawingId: state.drawingId, session: state.session, mapViewRequest: state.mapViewRequest, doc: preview.doc, readOnly: true } : state,
    [preview, state]);
  const value = useMemo(() => ({ state: shown, dispatch }), [shown]);
  const previewing = useMemo(() => ({ preview, show }), [preview]);
  return <EditorContext.Provider value={value}>
    <EditingContext.Provider value={editing}>
      <SavingContext.Provider value={saving}>
        <PreviewContext.Provider value={previewing}>{children}</PreviewContext.Provider>
      </SavingContext.Provider>
    </EditingContext.Provider>
  </EditorContext.Provider>;
}

export function useEditor() {
  const value = useContext(EditorContext);
  if (!value) throw new Error('useEditor must be used inside EditorProvider.');
  return value;
}

/** Who is editing the open drawing. */
export function useEditing() {
  const value = useContext(EditingContext);
  if (!value) throw new Error('useEditing must be used inside EditorProvider.');
  return value;
}

/** Look at an earlier version, or go back to the drawing with null. */
export function usePreview() {
  const value = useContext(PreviewContext);
  if (!value) throw new Error('usePreview must be used inside EditorProvider.');
  return value;
}

export function useSaving() {
  const value = useContext(SavingContext);
  if (!value) throw new Error('useSaving must be used inside EditorProvider.');
  return value;
}
