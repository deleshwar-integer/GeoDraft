import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useState, type Dispatch, type ReactNode } from 'react';
import type { FeatureCollection } from 'geojson';
import { layerKey, useLayers } from '../../layers';
import { useRun } from '../../run';
import { clearDraft, readDraft, writeDraft } from '../lib/draft-storage';
import { isEditableLayer, type EditableLayerId } from '../lib/types';
import { editorReducer, initialEditorState, type EditorAction, type EditorState } from './editor-reducer';

interface EditorContextValue {
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  /** True when this browser refused to keep the edits, so exporting is the only way to save them. */
  saveFailed: boolean;
  saveEdits(): boolean;
  /** Throw away every edit and show the lines the engine extracted. */
  revertToExtracted(): void;
}

const EditorContext = createContext<EditorContextValue | null>(null);
const AUTOSAVE_DELAY_MS = 800;

export function EditorProvider({ children }: { children: ReactNode }) {
  const { runId } = useRun();
  const { runId: layersRunId, layers } = useLayers();
  const [state, dispatch] = useReducer(editorReducer, initialEditorState);
  const [saveFailed, setSaveFailed] = useState(false);

  // A new run starts a new document, restoring edits this browser kept for it.
  useEffect(() => {
    dispatch({ type: 'begin', runId: runId || null, draft: runId ? readDraft(runId) : null });
    setSaveFailed(false);
  }, [runId]);

  // Hand each editable layer to the editor once its data arrives, unless restored edits already cover it.
  useEffect(() => {
    if (!runId || layersRunId !== runId || state.runId !== runId) return;
    for (const { entry, data } of layers) {
      const layer = layerKey(entry.name);
      if (data && isEditableLayer(layer) && !state.doc.layers.includes(layer)) dispatch({ type: 'load-layer', layer, data });
    }
  }, [runId, layersRunId, layers, state.runId, state.doc.layers]);

  const saveEdits = useCallback(() => {
    if (!state.runId || state.runId !== runId || !state.dirty) return false;
    const saved = writeDraft(state.runId, state.doc);
    setSaveFailed(!saved);
    return saved;
  }, [runId, state.runId, state.dirty, state.doc]);

  useEffect(() => {
    if (!state.runId || !state.dirty) return;
    const timer = setTimeout(saveEdits, AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [state.runId, state.dirty, saveEdits]);

  const revertToExtracted = useCallback(() => {
    const sources: Partial<Record<EditableLayerId, FeatureCollection>> = {};
    for (const { entry, data } of layers) {
      const layer = layerKey(entry.name);
      if (data && isEditableLayer(layer)) sources[layer] = data;
    }
    if (state.runId) clearDraft(state.runId);
    setSaveFailed(false);
    dispatch({ type: 'revert', sources });
  }, [layers, state.runId]);

  const value = useMemo(() => ({ state, dispatch, saveFailed, saveEdits, revertToExtracted }), [state, saveFailed, saveEdits, revertToExtracted]);
  return <EditorContext.Provider value={value}>{children}</EditorContext.Provider>;
}

export function useEditor() {
  const value = useContext(EditorContext);
  if (!value) throw new Error('useEditor must be used inside EditorProvider.');
  return value;
}
