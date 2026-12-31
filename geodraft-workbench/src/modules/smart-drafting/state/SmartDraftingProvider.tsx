import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { touchedLineIds, useEditor, useSaving } from '../../editor';
import { layerKey, useLayers } from '../../layers';
import { useRun } from '../../run';
import { getDraftingConfig } from '../api/drafting-api';
import { DIMENSION_LAYER } from '../core/commands/inquire';
import { OUTLINE_LAYERS } from '../core/drawing';
import { ToolAccess } from './tool-access';
import { DraftingWorkspace, type FileActions, type LayerData, type WorkspacePorts } from './workspace';

interface SmartDraftingValue {
  /** Off until the server says that this installation has Smart Drafting switched on. */
  enabled: boolean;
  workspace: DraftingWorkspace;
  access: ToolAccess;
}

const SmartDraftingContext = createContext<SmartDraftingValue | null>(null);

/** Keeps one drafting workspace for the app and lets it follow the open run, the editor's drawing and the layer panel. */
export function SmartDraftingProvider({ children }: { children: ReactNode }) {
  const { drawingId, runId } = useRun();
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

  // The administrator's choice is read at the start and whenever this window is used again, so open windows follow it.
  const [access] = useState(() => new ToolAccess());
  useEffect(() => {
    const follow = () => {
      const { disabled } = access.store.get(), now = workspace.store.get().disabledTools;
      if (disabled.size !== now.size || [...disabled].some(name => !now.has(name))) workspace.restrict(disabled);
    };
    const load = () => void access.load(), stop = access.store.subscribe(follow);
    follow();
    load();
    window.addEventListener('focus', load);
    return () => { stop(); window.removeEventListener('focus', load); };
  }, [access, workspace]);

  useEffect(() => {
    let mounted = true;
    // A server without this feature answers with an error. The app then works as it did before.
    getDraftingConfig().then(config => { if (mounted) setEnabled(config.enabled); }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  // The run is read when drafting first needs it, which includes showing outlines that were edited earlier.
  const [wanted, setWanted] = useState('');
  const hasObjects = Object.keys(state.doc.drafting ?? {}).length > 0;
  useEffect(() => { if (enabled && drawingId && hasObjects) setWanted(drawingId); }, [enabled, drawingId, hasObjects]);
  useEffect(() => { void workspace.open(wanted && wanted === drawingId ? runId : null, drawingId); }, [workspace, wanted, drawingId, runId]);
  useLayoutEffect(() => { workspace.sync(); }, [workspace, state.doc, state.drawingId, layerData]);

  const value = useMemo(() => ({ enabled, workspace, access, want: setWanted }), [enabled, workspace, access]);
  return <SmartDraftingContext.Provider value={value}>{children}</SmartDraftingContext.Provider>;
}

function useValue() {
  const value = useContext(SmartDraftingContext);
  if (!value) throw new Error('Smart Drafting must be used inside SmartDraftingProvider.');
  return value as SmartDraftingValue & { want(drawingId: string): void };
}

export const useSmartDrafting = (): SmartDraftingValue => useValue();

/** Let the OPEN, SAVEAS, CHECKPOINT, SECTION, NOTE and XREF commands reach the page. */
export function useFileCommands(actions: FileActions | null) {
  const { workspace } = useValue();
  useEffect(() => { workspace.files = actions; }, [workspace, actions]);
}

/** Read the coordinates of the open run on other steps too, while something there shows them. */
export function useWantedRun(wanted: boolean) {
  const { enabled, want } = useValue(), { drawingId } = useRun();
  useEffect(() => { if (wanted && enabled && drawingId) want(drawingId); }, [wanted, enabled, drawingId, want]);
}

/** Read the open run while drafting, and stop a running command when the engineer leaves. */
export function useDraftingRun(active: boolean) {
  const { workspace, access, want } = useValue(), { drawingId } = useRun(), { dispatch } = useEditor();
  useEffect(() => {
    if (!active) return;
    want(drawingId);
    void access.load();
    // The editor's own tools stay out of the way.
    dispatch({ type: 'set-tool', tool: 'select' });
    dispatch({ type: 'clear-selection' });
    return () => {
      workspace.session.cancel(false);
      workspace.input.type('');
      workspace.checks.finishAdjusting();
    };
  }, [active, drawingId, want, workspace, access, dispatch]);
}

/**
 * Whether the road editing tools have the map. They do on the Drafting step until a command starts, and again when it
 * ends. Both read the same clicks and keys, so only one of them can listen at a time.
 */
export function useRoadToolsActive(drafting: boolean) {
  const { workspace: { session } } = useValue();
  return !useSyncExternalStore(session.subscribe, () => session.busy) && drafting;
}

const sameIds = (ids: readonly string[]) => [...new Set(ids)].sort().join(' ');

/** Let a command take over from the road editing tools and give the map back, with one selection for both. */
export function useRoadToolsHandover(active: boolean) {
  const { workspace: { session } } = useValue(), { state: { selection, tool, doc }, dispatch } = useEditor();
  const roadTools = useRoadToolsActive(active), selected = useSession().selection, agreed = useRef('');
  // A command starts from a clean slate: whatever a road editing tool had half finished is dropped.
  const drop = active && !roadTools && tool !== 'select';
  useEffect(() => { if (drop) dispatch({ type: 'set-tool', tool: 'select' }); }, [drop, dispatch]);
  useEffect(() => {
    if (!roadTools) return;
    const editor = touchedLineIds(selection).filter(id => doc.lines[id]), theirs = selected.ids.filter(id => doc.lines[id]);
    const mine = sameIds(editor), other = sameIds(theirs), last = agreed.current;
    agreed.current = mine;
    if (mine === other) return;
    // The side that changed since they last agreed wins. Lines a command left selected can be edited at once.
    if (other && other !== last) { agreed.current = other; dispatch({ type: 'select-lines', ids: theirs }); } else session.select(editor);
  }, [roadTools, selection, selected, doc, session, dispatch]);
}

/** Which tools are switched off, and how to change it. */
export function useToolAccess() {
  const { access } = useValue();
  return { ...useSyncExternalStore(access.store.subscribe, access.store.get), change: access.change, load: access.load };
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
