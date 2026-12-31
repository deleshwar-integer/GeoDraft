import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import { revisionOf } from '../../../../shared/draft/draft-document';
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
const EditingContext = createContext<(EditingLock & { wanted: boolean }) | null>(null);
const SavingContext = createContext<DraftSaving | null>(null);

export function EditorProvider({ children }: { children: ReactNode }) {
  const { drawingId, runId } = useRun();
  const { runId: layersRunId, layers } = useLayers();
  const [state, dispatch] = useReducer(editorReducer, initialEditorState);
  const { user, login } = useAuth();
  keepUnsentFor(login === 'off' ? '' : user.id);
  const saving = useDraftSaving(drawingId, state, dispatch);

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
  const readOnly = wanted && (!mine || behind);
  useEffect(() => { dispatch({ type: 'set-read-only', readOnly }); }, [readOnly]);

  // Hand each editable layer to the editor once its data arrives, unless the saved draft already covers it.
  useEffect(() => {
    if (!runId || layersRunId !== runId || state.drawingId !== drawingId) return;
    for (const { entry, data } of layers) {
      const layer = layerKey(entry.name);
      if (data && isEditableLayer(layer) && !state.doc.layers.includes(layer)) dispatch({ type: 'load-layer', layer, data });
    }
  }, [drawingId, runId, layersRunId, layers, state.drawingId, state.doc.layers]);

  const editing = useMemo(() => ({ ...lock, wanted }), [lock, wanted]);
  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <EditorContext.Provider value={value}>
    <EditingContext.Provider value={editing}>
      <SavingContext.Provider value={saving}>{children}</SavingContext.Provider>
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

export function useSaving() {
  const value = useContext(SavingContext);
  if (!value) throw new Error('useSaving must be used inside EditorProvider.');
  return value;
}
