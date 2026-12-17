import { createContext, useContext, useEffect, useMemo, useReducer, type Dispatch, type ReactNode } from 'react';
import { layerKey, useLayers } from '../../layers';
import { useRun } from '../../run';
import { isEditableLayer } from '../lib/types';
import { editorReducer, initialEditorState, type EditorAction, type EditorState } from './editor-reducer';
import { useDraftSaving, type DraftSaving } from './useDraftSaving';

interface EditorContextValue {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
}

const EditorContext = createContext<EditorContextValue | null>(null);
/** Apart from the editor itself, so that saving does not render everything that edits. */
const SavingContext = createContext<DraftSaving | null>(null);

export function EditorProvider({ children }: { children: ReactNode }) {
  const { runId } = useRun();
  const { runId: layersRunId, layers } = useLayers();
  const [state, dispatch] = useReducer(editorReducer, initialEditorState);
  const saving = useDraftSaving(runId, state, dispatch);

  // Hand each editable layer to the editor once its data arrives, unless the saved draft already covers it.
  useEffect(() => {
    if (!runId || layersRunId !== runId || state.runId !== runId) return;
    for (const { entry, data } of layers) {
      const layer = layerKey(entry.name);
      if (data && isEditableLayer(layer) && !state.doc.layers.includes(layer)) dispatch({ type: 'load-layer', layer, data });
    }
  }, [runId, layersRunId, layers, state.runId, state.doc.layers]);

  const value = useMemo(() => ({ state, dispatch }), [state]);
  return <EditorContext.Provider value={value}>
    <SavingContext.Provider value={saving}>{children}</SavingContext.Provider>
  </EditorContext.Provider>;
}

export function useEditor() {
  const value = useContext(EditorContext);
  if (!value) throw new Error('useEditor must be used inside EditorProvider.');
  return value;
}

export function useSaving() {
  const value = useContext(SavingContext);
  if (!value) throw new Error('useSaving must be used inside EditorProvider.');
  return value;
}
