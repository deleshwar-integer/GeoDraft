import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import type { FeatureCollection } from 'geojson';
import { useRun, type LayerEntry } from '../../run';
import { getLayer } from '../api/layer-api';
import { isDefaultLayer, isVisibleLayer, layerKey } from '../lib/layer-catalog';

export interface LayerState {
  entry: LayerEntry;
  enabled: boolean;
  loading: boolean;
  data?: FeatureCollection;
  error?: string;
}

interface LayersValue {
  /** The run these layers belong to; empty until the layers of the open run are ready. */
  runId: string;
  layers: LayerState[];
  toggleLayer(name: string, enabled: boolean): void;
}

interface State {
  runId: string;
  layers: LayerState[];
}

type Action =
  | { type: 'reset'; runId: string; catalog: LayerEntry[]; enabled: ReadonlySet<string>; loading: ReadonlySet<string> }
  | { type: 'patch'; runId: string; name: string; changes: Partial<LayerState> };

function defaultEntries(catalog: LayerEntry[]) {
  const hasBocCenterline = catalog.some(entry => layerKey(entry.name) === 'plat_boc_centerlines');
  return new Set(catalog.filter(({ name }) => isDefaultLayer(name) && isVisibleLayer(name)
    && (!hasBocCenterline || layerKey(name) !== 'road_centerlines')).map(({ name }) => name));
}

function reducer(state: State, action: Action): State {
  if (action.type === 'reset') {
    const { enabled, loading } = action;
    return {
      runId: action.runId,
      layers: action.catalog.map(entry => ({ entry, enabled: enabled.has(entry.name), loading: loading.has(entry.name) })),
    };
  }
  // A response that arrives after another run was opened belongs to nothing.
  if (action.runId !== state.runId) return state;
  return {
    ...state,
    layers: state.layers.map(layer => layer.entry.name === action.name ? { ...layer, ...action.changes } : layer),
  };
}

const LayersContext = createContext<LayersValue | null>(null);

export function LayersProvider({ children }: { children: ReactNode }) {
  const { runId, catalog, view } = useRun();
  const [state, dispatch] = useReducer(reducer, { runId: '', layers: [] });
  const latest = useRef(state);
  useEffect(() => { latest.current = state; });

  const load = useCallback(async (forRun: string, entry: LayerEntry) => {
    try {
      const data = await getLayer(entry);
      dispatch({ type: 'patch', runId: forRun, name: entry.name, changes: { data, loading: false, error: undefined } });
    } catch (error) {
      dispatch({
        type: 'patch', runId: forRun, name: entry.name,
        changes: { enabled: false, loading: false, error: error instanceof Error ? error.message : String(error) },
      });
    }
  }, []);

  useEffect(() => {
    const defaults = defaultEntries(catalog);
    const enabled = view ? new Set(catalog.map(entry => entry.name).filter(name => isVisibleLayer(name) && view.layers.includes(name))) : defaults;
    // The editor needs the road lines, and the map the boundary, also when the engineer had hidden them.
    const loading = new Set([...defaults, ...enabled]);
    dispatch({ type: 'reset', runId, catalog, enabled, loading });
    for (const entry of catalog) if (loading.has(entry.name)) void load(runId, entry);
  }, [runId, catalog, view, load]);

  const toggleLayer = useCallback((name: string, enabled: boolean) => {
    const { runId: current, layers } = latest.current;
    const layer = layers.find(item => item.entry.name === name);
    if (!layer) return;
    const needsData = enabled && !layer.data && !layer.loading;
    dispatch({
      type: 'patch', runId: current, name,
      changes: { enabled, loading: layer.loading || needsData, error: needsData ? undefined : layer.error },
    });
    if (needsData) void load(current, layer.entry);
  }, [load]);

  const ready = state.runId === runId;
  const value = useMemo(() => ({
    runId: ready ? runId : '',
    layers: ready ? state.layers : [],
    toggleLayer,
  }), [ready, runId, state.layers, toggleLayer]);
  return <LayersContext.Provider value={value}>{children}</LayersContext.Provider>;
}

export function useLayers() {
  const value = useContext(LayersContext);
  if (!value) throw new Error('useLayers must be used inside LayersProvider.');
  return value;
}
