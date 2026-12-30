import type { FeatureCollection } from 'geojson';
import { editorReducer, initialEditorState, type EditorAction, type EditorState } from '../../editor/state/editor-reducer';
import type { LngLat } from '../../../shared/types/geo';
import type { Candidate, Condition, RunDrafting } from '../api/drafting-api';
import { workFrame } from '../core/geo/work-frame';
import { pathNodes } from '../core/geometry/path';
import type { Vec } from '../core/geometry/vec';
import { DEFAULT_PREFERENCES, type Preferences } from '../lib/preferences';
import { DraftingWorkspace, type LayerData } from './workspace';

export const frame = workFrame([-87.9, 42.4]);
export const toPoints = (points: readonly Vec[]): LngLat[] => points.map(p => frame.toLngLat(p));
const collection = (type: 'LineString' | 'Polygon', items: readonly { points: readonly Vec[]; properties?: Record<string, unknown> }[]): FeatureCollection => ({
  type: 'FeatureCollection',
  features: items.map(({ points, properties = {} }) => ({ type: 'Feature', properties, geometry: type === 'Polygon' ? { type, coordinates: [toPoints(points)] } : { type, coordinates: toPoints(points) } })),
});

const RUN: RunDrafting = {
  origin: [-87.9, 42.4], grid_angle: 0, drawing: null, boundary: toPoints([[-500, -500], [500, -500], [500, 500], [-500, 500], [-500, -500]]), verified_widths: [], points: [], sources: [],
  conditions: {}, strategies: {}, usual_strategies: {}, automatic_conditions: ['duplicate_vertices', 'disconnected_endpoint'], settings: {}, limits: {},
};
const square = (x: number, y: number, size: number): Vec[] => [[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]];

/** The workspace on the editor's real reducer: two road edges, two buildings and the DA boundary, without a map or a page. */
export function testWorkspace(preferences: Partial<Preferences> = {}, run: Partial<RunDrafting> = {}) {
  const edges = collection('LineString', [{ points: [[0, 0], [50, 0], [100, 0]], properties: { name: 'Elm' } }, { points: [[0, 10], [50, 10], [100, 10]], properties: { name: 'Elm' } }]);
  const layers: LayerData[] = [
    { layer: 'road_left_edges', visible: true, data: edges },
    { layer: 'engineering_buildings', visible: true, data: collection('Polygon', [{ points: square(20, 20, 8), properties: { use: 'house' } }, { points: square(60, 20, 8) }]) },
    { layer: 'boundary', visible: true, data: collection('Polygon', [{ points: square(-500, -500, 1000) }]) },
  ];
  let state: EditorState = ([
    { type: 'begin', runId: 'r1', draft: null }, { type: 'load-layer', layer: 'road_left_edges', data: edges },
  ] as EditorAction[]).reduce(editorReducer, initialEditorState);
  const shown: string[] = [];
  const workspace = new DraftingWorkspace({
    dispatch: action => { state = editorReducer(state, action); }, current: () => state, layers: () => layers, save: () => true, showLayer: layer => { shown.push(layer); },
  }, { ...DEFAULT_PREFERENCES, ...preferences });
  // The same as opening a run, without asking a server.
  Object.assign(workspace as unknown as { runId: string }, { runId: 'r1' });
  workspace.use({ ...RUN, ...run });
  const [first, second] = state.doc.order;
  return {
    workspace, first, second, shown, layers,
    state: () => state,
    doc: () => state.doc,
    set: (next: EditorState) => { state = next; workspace.sync(); },
    metres: (id: string) => pathNodes(workspace.drawing().get(id)!.path).map(({ p }) => p.map(v => Math.round(v * 1e4) / 1e4 + 0)),
    type: (...texts: string[]) => texts.forEach(text => workspace.session.submit(text)),
    click: (...points: Vec[]) => points.forEach(p => workspace.session.click(p, 0.05)),
    last: () => workspace.session.getState().history.at(-1)?.text,
  };
}

export const candidate = (lineId: string, points: readonly Vec[] | 'remove', extra: Partial<Candidate> = {}): Candidate => ({
  strategy: 'vertex_snap', title: 'Local vertex snap', reason: 'It is the smallest valid change.', evidence: 'geometry', valid: true, chosen: true, violations: [], parameters: {}, metrics: {},
  changes: [points === 'remove' ? { line_id: lineId, remove: true } : { line_id: lineId, points: toPoints(points), arcs: null }], ...extra,
});
export const condition = (id: string, candidates: Candidate[], extra: Partial<Condition> = {}): Condition => ({
  id, type: 'vertex_outlier', title: 'Vertex out of place', severity: 'medium', message: 'A vertex is 0.500 m away.', line_ids: candidates.flatMap(item => item.changes.map(change => change.line_id)),
  vertices: {}, at: frame.toLngLat([50, 0]), measurements: {}, evidence: 'geometry', usual_strategy: 'vertex_snap', strategy: candidates[0]?.strategy ?? 'manual_qc', automatic: false, candidates,
  explanation: { condition: 'Vertex out of place', verified_width_m: null, strategy: 'Local vertex snap', displacement_m: 0.5, end_move_m: null, width_change_m: null, fixed_anchors: 2, reason: 'It moves 0.500 m.', action: 'review' },
  ...extra,
});
