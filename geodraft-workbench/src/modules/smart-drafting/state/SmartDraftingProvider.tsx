import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useEditor, useSaving } from '../../editor';
import { layerKey, useLayers } from '../../layers';
import { useRun } from '../../run';
import { getDraftingConfig } from '../api/drafting-api';
import { DIMENSION_LAYER } from '../core/commands/inquire';
import { OUTLINE_LAYERS } from '../core/drawing';
import { DraftingWorkspace, type LayerData, type WorkspacePorts } from './workspace';

interface SmartDraftingValue {
  /** Off until the server says that this installation has Smart Drafting switched on. */
  enabled: boolean;
  workspace: DraftingWorkspace;
}

const SmartDraftingContext = createContext<SmartDraftingValue | null>(null);

/** Keeps one drafting workspace for the app and lets it follow the open run, the editor's drawing and the layer panel. */
export function SmartDraftingProvider({ children }: { children: ReactNode }) {
  const { runId } = useRun();
  const { layers, toggleLayer } = useLayers();
  const { state, dispatch } = useEditor();
  const saving = useSaving();
  const [enabled, setEnabled] = useState(false);
  const layerData = useMemo(() => layers.map(({ entry, enabled: visible, data }): LayerData => ({ layer: layerKey(entry.name), visible, data })), [layers]);
  const latest = useRef({ state, layers, layerData, saving, toggleLayer });
  useLayoutEffect(() => { latest.current = { state, layers, layerData, saving, toggleLayer }; });

  const [workspace] = useState(() => {
    const ports: WorkspacePorts = {
      // The next step of a command works on the result of this one, so the edit has to be in place when this returns.
      dispatch: action => flushSync(() => dispatch(action)),
      current: () => latest.current.state,
      layers: () => latest.current.layerData,
      save() {
        const { status, saveNow } = latest.current.saving;
        if (status === 'saved') return false;
        saveNow();
        return true;
      },
      showLayer(layer, visible) {
        const entry = latest.current.layers.find(item => layerKey(item.entry.name) === layer);
        if (entry) latest.current.toggleLayer(entry.entry.name, visible);
      },
    };
    return new DraftingWorkspace(ports);
  });

  useEffect(() => {
    let mounted = true;
    // A server without this feature answers with an error. The app then works as it did before.
    getDraftingConfig().then(config => { if (mounted) setEnabled(config.enabled); }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  // The run is read when drafting first needs it, which includes showing outlines that were edited earlier.
  const [wanted, setWanted] = useState('');
  const hasObjects = Object.keys(state.doc.drafting ?? {}).length > 0;
  useEffect(() => { if (enabled && runId && hasObjects) setWanted(runId); }, [enabled, runId, hasObjects]);
  useEffect(() => { void workspace.open(wanted && wanted === runId ? runId : null); }, [workspace, wanted, runId]);
  useLayoutEffect(() => { workspace.sync(); }, [workspace, state.doc, state.runId, layerData]);

  const value = useMemo(() => ({ enabled, workspace, want: setWanted }), [enabled, workspace]);
  return <SmartDraftingContext.Provider value={value}>{children}</SmartDraftingContext.Provider>;
}

function useValue() {
  const value = useContext(SmartDraftingContext);
  if (!value) throw new Error('Smart Drafting must be used inside SmartDraftingProvider.');
  return value as SmartDraftingValue & { want(runId: string): void };
}

export const useSmartDrafting = (): SmartDraftingValue => useValue();

/** Read the open run while drafting, and stop a running command when the engineer leaves. */
export function useDraftingRun(active: boolean) {
  const { workspace, want } = useValue(), { runId } = useRun(), { dispatch } = useEditor();
  useEffect(() => {
    if (!active) return;
    want(runId);
    // The editor's own tools stay out of the way.
    dispatch({ type: 'set-tool', tool: 'select' });
    dispatch({ type: 'clear-selection' });
    return () => {
      workspace.session.cancel(false);
      workspace.input.type('');
      workspace.checks.finishAdjusting();
    };
  }, [active, runId, want, workspace, dispatch]);
}

export function useWorkspace() {
  const { workspace } = useValue();
  return { workspace, ...useSyncExternalStore(workspace.store.subscribe, workspace.store.get) };
}
export function useSession() {
  const { workspace: { session } } = useValue();
  return useSyncExternalStore(session.subscribe, session.getState);
}
export function useChecks() {
  const { workspace: { checks } } = useValue();
  return useSyncExternalStore(checks.store.subscribe, checks.store.get);
}
export function useCommandInput() {
  const { workspace: { input } } = useValue();
  return useSyncExternalStore(input.store.subscribe, input.store.get);
}
/** Changes with every mouse move. Only for small components. */
export function useCursor() {
  const { workspace: { session } } = useValue();
  return useSyncExternalStore(session.subscribeCursor, session.getCursor);
}

/** Layers whose edited version Smart Drafting draws, so the original must not be drawn as well. */
export function useDraftedLayers(): ReadonlySet<string> {
  const { state: { doc } } = useEditor(), { status } = useWorkspace(), { drafting } = doc;
  return useMemo(() => new Set(status === 'ready' ? Object.values(drafting ?? {}).map(item => item.layer).filter(layer => layer === DIMENSION_LAYER || OUTLINE_LAYERS.includes(layer)) : []), [drafting, status]);
}
