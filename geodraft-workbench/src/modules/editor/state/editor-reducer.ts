import { localFrame } from '../../../shared/lib/geo-math';
import { culDeSacEdit, fitCulDeSac, type CulOptions } from '../lib/cul-de-sac';
import type { FeatureCollection } from 'geojson';
import type { LngLat } from '../../../shared/types/geo';
import { intersectionCopies, replicateLine, type ReplicaMode } from '../lib/replicate-line';
import { fitCorner, type CornerPick } from '../lib/corner-fit';
import { sketchPath, smoothCurve, type RadiusCurve } from '../lib/curves';
import {
  addLine, cutBetweenPoints, type CutPoint, deleteVertices, emptyDocument, emptySelection, insertVertex, mergeVertices, pruneSelection,
  removeLines, setLayerLines, setLinePoints, splitAtSegment, toggleVertex, translateVertices,
} from '../lib/document-ops';
import type { StoredDraft } from '../lib/draft-storage';
import { linesFromCollection } from '../lib/features';
import {
  EDITABLE_LAYERS, MANUAL_LAYER, type DrawMode, type EditableLayerId, type EditorDocument, type EditorTool,
  type Selection, type VertexSelection,
} from '../lib/types';

const HISTORY_LIMIT = 100;

export interface EditorState {
  /** The run the document belongs to. */
  runId: string | null;
  doc: EditorDocument;
  past: EditorDocument[];
  future: EditorDocument[];
  selection: Selection;
  tool: EditorTool;
  drawMode: DrawMode;
  radiusCurve: RadiusCurve;
  replica: { id: string; mode: ReplicaMode; anchor?: LngLat; axes: LngLat[]; skipped: number[] } | null;
  culEditingId: string | null;
  culPicks: CornerPick[];
  culPoints: LngLat[];
  culOptions: CulOptions;
  cornerPicks: CornerPick[];
  cornerRadiusFt: string;
  cutStart: { lineId: string; position: CutPoint; point: LngLat } | null;
  /** Points placed for the line being drawn. */
  draft: LngLat[];
  /** Edits not yet exported. */
  dirty: boolean;
  /** When the edits restored from this browser were saved, or null for a fresh start. */
  restoredFrom: string | null;
}

export type EditorAction =
  | { type: 'begin'; runId: string | null; draft: StoredDraft | null }
  | { type: 'load-layer'; layer: EditableLayerId; data: FeatureCollection }
  | { type: 'revert'; sources: Partial<Record<EditableLayerId, FeatureCollection>> }
  | { type: 'set-tool'; tool: EditorTool }
  | { type: 'set-draw-mode'; mode: DrawMode }
  | { type: 'set-radius-curve'; options: RadiusCurve }
  | { type: 'select-line'; id: string; additive: boolean }
  | { type: 'select-vertex'; lineId: string; index: number; additive: boolean }
  | { type: 'select-vertices'; vertices: VertexSelection; additive: boolean }
  | { type: 'clear-selection' }
  | { type: 'translate'; vertices: VertexSelection; dLng: number; dLat: number; anchor?: { lineId: string; index: number; point: LngLat } }
  | { type: 'insert-vertex'; lineId: string; after: number; point: LngLat }
  | { type: 'delete-selection' }
  | { type: 'delete-vertex'; lineId: string; index: number }
  | { type: 'begin-replica'; id: string; mode: ReplicaMode }
  | { type: 'replica-point'; point: LngLat }
  | { type: 'toggle-intersection-copy'; index: number }
  | { type: 'undo-intersection-pick' }
  | { type: 'apply-intersection-copies' }
  | { type: 'begin-cul-edit'; id: string }
  | { type: 'cul-move-point'; index: number; point: LngLat }
  | { type: 'cul-move-center'; point: LngLat }
  | { type: 'cul-pick'; pick: CornerPick }
  | { type: 'cul-point'; point: LngLat }
  | { type: 'cul-options'; options: CulOptions }
  | { type: 'cul-back' }
  | { type: 'apply-cul' }
  | { type: 'corner-pick'; pick: CornerPick }
  | { type: 'corner-radius'; radius: string }
  | { type: 'apply-corner' }
  | { type: 'cut-point'; lineId: string; position: CutPoint; point: LngLat }
  | { type: 'split-line'; lineId: string; segment: number }
  | { type: 'add-draft-point'; point: LngLat }
  | { type: 'undo-draft-point' }
  | { type: 'cancel-draft' }
  | { type: 'finish-draft' }
  | { type: 'stop-drawing' }
  | { type: 'smooth-selection' }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'mark-exported' };

export const initialEditorState: EditorState = {
  runId: null,
  doc: emptyDocument(),
  past: [],
  future: [],
  selection: emptySelection(),
  tool: 'select',
  drawMode: 'radius',
  replica: null,
  culEditingId: null,
  culPicks: [],
  culPoints: [],
  culOptions: { bulbFt: '', entryFt: '15' },
  cornerPicks: [],
  cornerRadiusFt: '',
  radiusCurve: { radius: '', side: 1 },
  cutStart: null,
  draft: [],
  dirty: false,
  restoredFrom: null,
};

/** Make `doc` the current document and keep the previous one for undo. */
function commit(state: EditorState, doc: EditorDocument, selection = state.selection): EditorState {
  if (doc === state.doc) return state;
  return {
    ...state,
    doc,
    past: [...state.past, state.doc].slice(-HISTORY_LIMIT),
    future: [],
    selection: pruneSelection(doc, selection),
    dirty: true,
    cutStart: null,
  };
}

/** Delete points and keep the lines they belonged to selected, so editing can carry on without re-selecting. */
function deletePoints(state: EditorState, vertices: VertexSelection): EditorState {
  const doc = deleteVertices(state.doc, vertices);
  return commit(state, doc, { lineIds: Object.keys(vertices).filter(id => doc.lines[id]), vertices: {} });
}

function fromSources(sources: Partial<Record<EditableLayerId, FeatureCollection>>) {
  let doc = emptyDocument();
  for (const layer of EDITABLE_LAYERS) {
    const data = sources[layer];
    if (data) doc = setLayerLines(doc, layer, linesFromCollection(layer, data));
  }
  return doc;
}

function selectedVertexCount(selection: Selection) {
  return Object.values(selection.vertices).reduce((total, indexes) => total + indexes.length, 0);
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case 'begin':
      // Kept edits come back whole. Layers they do not cover load from the engine afterwards.
      return {
        ...initialEditorState,
        runId: action.runId,
        doc: action.draft?.doc ?? emptyDocument(),
        dirty: !!action.draft,
        restoredFrom: action.draft?.savedAt ?? null,
      };

    case 'load-layer':
      return state.runId
        ? { ...state, doc: setLayerLines(state.doc, action.layer, linesFromCollection(action.layer, action.data)) }
        : state;

    case 'revert':
      return {
        ...initialEditorState,
        runId: state.runId,
        tool: state.tool,
        drawMode: state.drawMode,
        doc: fromSources(action.sources),
      };

    case 'set-tool':
      return { ...state, tool: action.tool, culEditingId: null, culPicks: [], culPoints: [], draft: [], replica: null, cutStart: null, cornerPicks: [], cornerRadiusFt: '' };

    case 'set-draw-mode':
      return { ...state, drawMode: action.mode, draft: [] };

    case 'set-radius-curve':
      return { ...state, radiusCurve: action.options };

    case 'select-line': {
      const already = state.selection.lineIds.includes(action.id);
      const lineIds = action.additive
        ? already ? state.selection.lineIds.filter(id => id !== action.id) : [...state.selection.lineIds, action.id]
        : [action.id];
      return { ...state, selection: { lineIds, vertices: action.additive ? state.selection.vertices : {} } };
    }

    case 'select-vertex': {
      const base = action.additive ? state.selection : emptySelection();
      return {
        ...state,
        selection: {
          lineIds: base.lineIds,
          vertices: action.additive
            ? toggleVertex(base.vertices, action.lineId, action.index)
            : { [action.lineId]: [action.index] },
        },
      };
    }

    case 'select-vertices':
      return {
        ...state,
        selection: action.additive
          ? { lineIds: state.selection.lineIds, vertices: mergeVertices(state.selection.vertices, action.vertices) }
          : { lineIds: [], vertices: action.vertices },
      };

    case 'clear-selection':
      return state.selection.lineIds.length || selectedVertexCount(state.selection)
        ? { ...state, selection: emptySelection() }
        : state;

    case 'translate':
      return commit(state, translateVertices(state.doc, action.vertices, action.dLng, action.dLat, action.anchor));

    case 'insert-vertex': {
      const doc = insertVertex(state.doc, action.lineId, action.after, action.point);
      return commit(state, doc, { lineIds: state.selection.lineIds, vertices: { [action.lineId]: [action.after + 1] } });
    }

    case 'delete-selection': {
      const { lineIds, vertices } = state.selection;
      if (selectedVertexCount(state.selection)) return deletePoints(state, vertices);
      return commit(state, removeLines(state.doc, lineIds), emptySelection());
    }

    case 'delete-vertex': {
      // Deleting a vertex that is part of the selection deletes the whole selected set.
      const selected = state.selection.vertices[action.lineId]?.includes(action.index);
      return deletePoints(state, selected ? state.selection.vertices : { [action.lineId]: [action.index] });
    }

    case 'begin-replica':
      return state.doc.lines[action.id]
        ? { ...state, tool: 'replica', draft: [], replica: { id: action.id, mode: action.mode, axes: [], skipped: [] } }
        : state;

    case 'replica-point': {
      const { replica } = state;
      if (state.tool !== 'replica' || !replica) return state;
      const line = state.doc.lines[replica.id];
      if (!line) return state;
      if (!replica.anchor && replica.mode !== 'rotate') return { ...state, replica: { ...replica, anchor: action.point } };
      if (replica.mode === 'intersection') {
        if (replica.axes.length === 2 || replica.anchor?.every((value, index) => value === action.point[index])) return state;
        return { ...state, replica: { ...replica, axes: [...replica.axes, action.point] } };
      }
      const copy = replicateLine(line, replica.mode, replica.anchor ?? action.point, action.point);
      if (!copy) return state;
      const { doc, id } = addLine(state.doc, copy);
      return { ...commit(state, doc, { lineIds: [id], vertices: {} }), tool: 'select', replica: null };
    }

    case 'toggle-intersection-copy': {
      const { replica } = state;
      if (replica?.mode !== 'intersection') return state;
      const skipped = replica.skipped.includes(action.index)
        ? replica.skipped.filter(index => index !== action.index) : [...replica.skipped, action.index];
      return { ...state, replica: { ...replica, skipped } };
    }

    case 'undo-intersection-pick': {
      const { replica } = state;
      if (replica?.mode !== 'intersection') return state;
      return { ...state, replica: { ...replica, axes: replica.axes.slice(0, -1), skipped: [] } };
    }

    case 'apply-intersection-copies': {
      const { replica } = state;
      if (state.tool !== 'replica' || replica?.mode !== 'intersection' || !replica.anchor || !state.doc.lines[replica.id]) return state;
      const copies = intersectionCopies(state.doc.lines[replica.id], replica.anchor, replica.axes);
      let doc = state.doc;
      const lineIds: string[] = [];
      copies.forEach((copy, index) => {
        if (replica.skipped.includes(index)) return;
        const added = addLine(doc, copy);
        doc = added.doc;
        lineIds.push(added.id);
      });
      if (!lineIds.length) return state;
      return { ...commit(state, doc, { lineIds, vertices: {} }), tool: 'select', replica: null };
    }



    case 'begin-cul-edit': {
      const saved=culDeSacEdit(state.doc,action.id);
      if(!saved) return state;
      return {...state,tool:'cul-de-sac',culEditingId:action.id,culPicks:saved.picks,
        culPoints:saved.clicks,culOptions:saved.options,cutStart:null,cornerPicks:[],replica:null,draft:[]};
    }
    case 'cul-move-point': {
      if(state.tool!=='cul-de-sac' || state.culPoints.length!==3 || action.index<0 || action.index>=3) return state;
      const fit=fitCulDeSac(state.doc,state.culPicks,state.culPoints,state.culOptions,state.culEditingId);
      const controls=fit.bulbPoints.length===3?fit.bulbPoints:state.culPoints;
      return {...state,culPoints:controls.map((p,i)=>i===action.index?action.point:p),
        culOptions:{...state.culOptions,bulbFt:''}};
    }
    case 'cul-move-center': {
      if(state.tool!=='cul-de-sac') return state;
      const fit=fitCulDeSac(state.doc,state.culPicks,state.culPoints,state.culOptions,state.culEditingId);
      if(!fit.center) return state;
      const frame=localFrame(fit.center);
      const delta=frame.toLocal(action.point);
      const culPoints=state.culPoints.map(p=>{
        const xy=frame.toLocal(p);
        return frame.toLngLat(xy[0]+delta[0],xy[1]+delta[1]);
      });
      return {...state,culPoints};
    }
    case 'cul-pick':
      if (state.tool !== 'cul-de-sac' || state.culPicks.length >= 2 || state.culPicks.some(p=>p.lineId===action.pick.lineId)) return state;
      return { ...state, culPicks: [...state.culPicks,action.pick] };
    case 'cul-point':
      return state.tool==='cul-de-sac' && state.culPicks.length===2 && state.culPoints.length<3
        ? { ...state, culPoints:[...state.culPoints,action.point] } : state;
    case 'cul-options':
      return { ...state, culOptions:action.options };
    case 'cul-back':
      return state.culPoints.length ? { ...state,culPoints:state.culPoints.slice(0,-1) }
        : state.culEditingId ? state : { ...state,culPicks:state.culPicks.slice(0,-1) };
    case 'apply-cul': {
      const result = state.tool==='cul-de-sac' && fitCulDeSac(state.doc,state.culPicks,state.culPoints,state.culOptions,state.culEditingId).apply?.();
      if (!result) return state;
      return { ...commit(state,result.doc,{lineIds:result.selected,vertices:{}}),tool:'select',culEditingId:null,culPicks:[],culPoints:[] };
    }
    case 'corner-pick': {
      if (state.tool !== 'corner') return state;
      const picks = state.cornerPicks.length === 2 ? [] : state.cornerPicks;
      if (picks.some(pick => pick.lineId === action.pick.lineId && pick.segment === action.pick.segment)) return state;
      return { ...state, cornerPicks: [...picks, action.pick] };
    }

    case 'corner-radius':
      return { ...state, cornerRadiusFt: action.radius };

    case 'apply-corner': {
      const result = state.tool === 'corner' && fitCorner(state.doc, state.cornerPicks, state.cornerRadiusFt)?.apply?.();
      if (!result) return state;
      const next = commit(state, result.doc, { lineIds: result.selected, vertices: {} });
      return { ...next, tool: 'select', cornerPicks: [], cornerRadiusFt: '' };
    }

    case 'cut-point': {
      if (state.tool !== 'cut') return state;
      const { cutStart } = state;
      if (!cutStart) return { ...state, cutStart: action };
      if (cutStart.lineId !== action.lineId) return state;
      const doc = cutBetweenPoints(state.doc, action.lineId, cutStart.position, action.position);
      if (doc === state.doc) return state;
      const lineIds = doc.order.filter(id => id === action.lineId || !state.doc.lines[id]);
      return { ...commit(state, doc, { lineIds, vertices: {} }), tool: 'select' };
    }

    case 'split-line':
      return commit(state, splitAtSegment(state.doc, action.lineId, action.segment), emptySelection());

    case 'add-draft-point': {
      if (state.drawMode === 'radius' && state.draft.length >= 2) return state;
      if (state.drawMode === 'radius' && state.draft[0]?.every((value, index) => value === action.point[index])) return state;
      const draft = [...state.draft, action.point];
      return state.tool === 'draw' && state.drawMode === 'arc' && draft.length === 3
        ? finishDraft({ ...state, draft })
        : { ...state, draft };
    }

    case 'undo-draft-point':
      return state.draft.length ? { ...state, draft: state.draft.slice(0, -1) } : state;

    case 'cancel-draft':
      return state.draft.length ? { ...state, draft: [] } : state;

    case 'finish-draft':
      return finishDraft(state);

    case 'stop-drawing': {
      if (state.tool !== 'draw') return state;
      const finished = finishDraft(state);
      return { ...finished, tool: 'select', draft: [] };
    }

    case 'smooth-selection': {
      const ids = state.selection.lineIds.length ? state.selection.lineIds : Object.keys(state.selection.vertices);
      let doc = state.doc;
      for (const id of ids) {
        const line = doc.lines[id];
        if (line) doc = setLinePoints(doc, id, smoothCurve(line.points));
      }
      return commit(state, doc, { lineIds: state.selection.lineIds, vertices: {} });
    }

    case 'undo': {
      const previous = state.past.at(-1);
      if (!previous) return state;
      return {
        ...state,
        doc: previous,
        past: state.past.slice(0, -1),
        future: [state.doc, ...state.future],
        selection: pruneSelection(previous, state.selection),
        dirty: true,
        cutStart: null,
      };
    }

    case 'redo': {
      const [next, ...rest] = state.future;
      if (!next) return state;
      return {
        ...state,
        doc: next,
        past: [...state.past, state.doc],
        future: rest,
        selection: pruneSelection(next, state.selection),
        dirty: true,
        cutStart: null,
      };
    }

    case 'mark-exported':
      return { ...state, dirty: false };
  }
}

function finishDraft(state: EditorState): EditorState {
  if (state.drawMode === 'arc' && state.draft.length < 3) return state;
  const points = sketchPath(state.draft, state.drawMode, state.radiusCurve);
  if (state.drawMode === 'radius' && points.length < 2) return state;
  if (points.length < 2) return { ...state, draft: [] };
  const { doc, id } = addLine(state.doc, { layer: MANUAL_LAYER, points, properties: {}, manual: true });
  return { ...commit(state, doc, { lineIds: [id], vertices: {} }), tool: 'select', draft: [] };
}
