import { isRoadCenter } from '../lib/boc-alignment';
import { referenceGap, type RowFieldReference } from '../lib/row-field-reference';
import { applyRowOffset, bocOffsetSource, detectRowGap, type RowOffsetOptions } from '../lib/row-offset';
import { matchRowApproaches } from '../lib/row-around-curve';
import { rowForAllCurves } from '../lib/row-for-all-curves';
import { changeSavedCurve, type CurveChange } from '../lib/saved-curves';
import { revisionOf, withLayersFrom } from '../../../../shared/draft/draft-document';
import type { DraftTransaction } from '../../../../shared/draft/draft-transactions';
import { addLocalEdgeControl, deformAutomaticDetail, deformEdgeDetail, deformLocalEdge, smoothLocalEdge } from '../lib/local-edge-edit';
import { moveRawEdgeVertices } from '../lib/raw-edge-edit';
import { redrawEdgeSection, type EdgeTrace } from '../lib/edge-redraw';
import { edgePath } from '../lib/local-edge-edit';
import { changesOutside, type LineEdit } from '../../../shared/lib/area';
import { localFrame, nearestSegment } from '../../../shared/lib/geo-math';
import { culDeSacEdit, culDeSacOwners, fitCulDeSac, type CulOptions } from '../lib/cul-de-sac';
import type { FeatureCollection } from 'geojson';
import type { LngLat } from '../../../shared/types/geo';
import { intersectionCopies, replicateLine, type ReplicaMode } from '../lib/replicate-line';
import { fitCorner, type CornerPick } from '../lib/corner-fit';
import { prepareRoadShift, shiftRoadSection } from '../lib/road-section-shift';
import { sketchPath, smoothCurve, type RadiusCurve } from '../lib/curves';
import {
  addLine, cutBetweenPoints, type CutPoint, deleteVertices, emptyDocument, emptySelection, insertVertex, mergeVertices, pruneSelection,
  removeLines, setLayerLines, setLinePoints, splitAtSegment, toggleVertex, translateVertices,
} from '../lib/document-ops';
import type { StoredDraft } from '../lib/draft-storage';
import { linesFromCollection } from '../lib/features';
import {
  MANUAL_LAYER, type DrawMode, type EditableLayerId, type EditorDocument, type EditorTool,
  type Selection, type VertexSelection,
} from '../lib/types';
import { commit, rebaseOnto, redo, undo } from './history';

export interface EditorState {
  /** The run the document belongs to. */
  drawingId: string | null;
  doc: EditorDocument;
  /** Names this editing session, so that no two edits share an operation id. */
  session: string;
  /** Confirmed edits that undo can take back, oldest first. */
  past: DraftTransaction[];
  /** Undone edits that redo can bring back, next first. */
  future: DraftTransaction[];
  /** Confirmed edits, undo and redo included, that the server has not acknowledged yet. Oldest first. */
  pending: DraftTransaction[];
  selection: Selection;
  tool: EditorTool;
  drawMode: DrawMode;
  radiusCurve: RadiusCurve;
  replica: { id: string; mode: ReplicaMode; anchor?: LngLat; axes: LngLat[]; skipped: number[] } | null;
  rowOffset: RowOffsetOptions | null;
  roadShift: { id: string; point: LngLat } | null;
  culEditingId: string | null;
  culRepairing: boolean;
  culEditApproaches: boolean;
  edgeTrace: EdgeTrace | null;
  localControlCount: number;
  showVertexPoints: boolean;
  mapViewRequest: {serial:number;kind:'in'|'out'|'focus'} | null;
  showLocalDetail: boolean;
  culPicks: CornerPick[];
  culPoints: LngLat[];
  /** Picks and bulb points taken back with cul-back, next to redo last. */
  culUndone: ({ pick: CornerPick } | { point: LngLat })[];
  culOptions: CulOptions;
  cornerPicks: CornerPick[];
  cornerRadiusFt: string;
  cutStart: { lineId: string; position: CutPoint; point: LngLat } | null;
  /** Points placed for the line being drawn. */
  draft: LngLat[];
  /** Edits not yet exported. */
  dirty: boolean;
  /** When the edits this session started from were saved, or null for a fresh start. */
  restoredFrom: string | null;
  /** Someone else is editing, or this person may only look. */
  readOnly: boolean;
  /** Where edits are allowed, or null for everywhere. */
  editArea: EditArea | null;
  /** Counts the edits that were refused because they reached outside `editArea`. */
  refused: number;
}

export interface EditArea {
  name: string;
  area: LngLat[][];
}

export type EditorAction =
  | { type: 'set-row-field-reference'; sourceId: string; reference: RowFieldReference }
  | { type: 'begin-row-offset'; id: string }
  | { type: 'set-row-offset'; options: RowOffsetOptions }
  | { type: 'toggle-row-offset-target'; id: string }
  | { type: 'apply-row-offset' }
  /** Give the ROW the shape of every BOC curve, or of the listed ones, as one step. */
  | { type: 'apply-row-all'; ids?: readonly string[] }
  | { type: 'edit-saved-curve'; id: string; slot: number; change: CurveChange }
  | { type: 'begin'; drawingId: string | null; draft: StoredDraft | null; session?: string; pending?: DraftTransaction[] }
  | { type: 'set-read-only'; readOnly: boolean }
  | { type: 'set-edit-area'; editArea: EditArea | null }
  /** The server has saved these edits. */
  | { type: 'acknowledge'; drawingId: string; operationIds: string[] }
  /** Save this window's drawing over a draft that changed elsewhere, or that does not have it yet. */
  | { type: 'save-over'; saved: EditorDocument; doc?: EditorDocument }
  /** An edit another tool worked out as a whole document. */
  | { type: 'commit-document'; doc: EditorDocument; selection?: Selection; tag?: string }
  | { type: 'load-layer'; layer: EditableLayerId; data: FeatureCollection }
  /** Back to the lines the engine extracted. */
  | { type: 'revert'; extracted: EditorDocument }
  | { type: 'set-tool'; tool: EditorTool }
  | { type: 'set-draw-mode'; mode: DrawMode }
  | { type: 'set-radius-curve'; options: RadiusCurve }
  | { type: 'select-line'; id: string; additive: boolean }
  /** Lines another tool selected. */
  | { type: 'select-lines'; ids: readonly string[] }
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
  | { type: 'pick-road-shift'; id: string; point: LngLat }
  | { type: 'apply-road-shift'; target: LngLat }
  | { type: 'begin-edge-trace'; id: string }
  | { type: 'trace-edge-point'; point: LngLat }
  | { type: 'trace-whole-edge' }
  | { type: 'trace-edge-undo' }
  | { type: 'trace-edge-smooth'; smooth: boolean }
  | { type: 'finish-edge-trace' }
  | { type: 'set-cul-approach-edit'; enabled: boolean }
  | { type: 'smooth-local-edges'; ids: string[] }
  | { type: 'auto-edge-detail-drag'; id: string; from: LngLat; point: LngLat }
  | { type: 'set-vertex-points'; visible: boolean }
  | { type: 'editor-map-view'; kind: 'in'|'out'|'focus' }
  | { type: 'set-local-detail'; visible: boolean }
  | { type: 'local-edge-detail-drag'; id: string; from: LngLat; point: LngLat; radius: number }
  | { type: 'set-local-control-count'; count: number }
  | { type: 'local-edge-drag'; id: string; distance: number; point: LngLat }
  | { type: 'add-local-control'; id: string; point: LngLat }
  | { type: 'begin-cul-repair'; id: string }
  | { type: 'begin-cul-edit'; id: string }
  | { type: 'cul-move-point'; index: number; point: LngLat }
  | { type: 'cul-move-center'; point: LngLat }
  | { type: 'cul-pick'; pick: CornerPick }
  | { type: 'cul-point'; point: LngLat }
  | { type: 'cul-options'; options: CulOptions }
  | { type: 'cul-back' }
  | { type: 'cul-redo' }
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
  /** `revision` is the drawing that was exported, which may not be the newest one any more. */
  | { type: 'mark-exported'; revision: number };

export const initialEditorState: EditorState = {
  drawingId: null,
  doc: emptyDocument(),
  session: '',
  past: [],
  future: [],
  pending: [],
  selection: emptySelection(),
  tool: 'select',
  drawMode: 'radius',
  replica: null,
  rowOffset: null,
  roadShift: null,
  culEditingId: null,
  culRepairing: false,
  culEditApproaches: false,
  edgeTrace: null,
  localControlCount: 8,
  showVertexPoints: false,
  mapViewRequest: null,
  showLocalDetail: false,
  culPicks: [],
  culPoints: [],
  culUndone: [],
  culOptions: { bulbFt: '', entryFt: '', exitFt: '' },
  cornerPicks: [],
  cornerRadiusFt: '',
  radiusCurve: { radius: '', side: 1 },
  cutStart: null,
  draft: [],
  dirty: false,
  restoredFrom: null,
  readOnly: false,
  editArea: null,
  refused: 0,
};

/** Delete points and keep the lines they belonged to selected, so editing can carry on without re-selecting. */
function rawVertices(doc: EditorDocument, vertices: VertexSelection): VertexSelection {
  const managed=culDeSacOwners(doc);
  return Object.fromEntries(Object.entries(vertices).filter(([id])=>!managed.has(id)));
}

function deletePoints(state: EditorState, operation: string, vertices: VertexSelection): EditorState {
  if(!state.showVertexPoints) vertices=rawVertices(state.doc,vertices);
  if(!Object.keys(vertices).length) return state;
  const doc = deleteVertices(state.doc, vertices);
  return commit(state, operation, doc, { lineIds: Object.keys(vertices).filter(id => doc.lines[id]), vertices: {} });
}

/** Load the engine's lines of a layer. Lines already drawn in it stay. */
function loadLayer(doc: EditorDocument, layer: EditableLayerId, data: FeatureCollection) {
  const drawn = doc.order.map(id => doc.lines[id]).filter(line => line.layer === layer);
  return setLayerLines(doc, layer, [...linesFromCollection(layer, data), ...drawn]);
}

function refreshPickedEdges(doc:EditorDocument,picks:CornerPick[]) {
  return picks.map(p=>{
    const line=doc.lines[p.lineId];
    return line?{...p,segment:nearestSegment(line.points,p.point)?.index??0}:p;
  });
}

/** The picked approaches of an unfinished cul-de-sac, found again on lines that undo or redo changed. */
function withPickedEdges(state: EditorState): EditorState {
  return state.tool === 'cul-de-sac' && !state.culEditingId ? { ...state, culPicks: refreshPickedEdges(state.doc, state.culPicks) } : state;
}

function selectedVertexCount(selection: Selection) {
  return Object.values(selection.vertices).reduce((total, indexes) => total + indexes.length, 0);
}

/** What may change the drawing while it is read-only: loading it. */
const LOADING: ReadonlySet<EditorAction['type']> = new Set(['begin', 'load-layer', 'acknowledge']);
/**
 * What may reach outside the area for edits. Undo and redo go back to a state that was allowed. The next two are about the
 * whole drawing. Drafting commands check the area themselves, with their other rules, so that they can say what is wrong.
 */
const ANYWHERE: ReadonlySet<EditorAction['type']> = new Set(['undo', 'redo', 'revert', 'save-over', 'commit-document']);

function reachesOutside({ doc, pending, editArea }: EditorState, next: EditorState): boolean {
  if (!editArea) return false;
  const known = new Set(pending), lines = new Set<string>(), edits: LineEdit[] = [];
  for (const { changes } of next.pending.filter(edit => !known.has(edit))) {
    for (const change of changes) {
      if (change.type === 'SET_OBJECT') edits.push({ before: change.before?.points ?? null, after: change.after?.points ?? null });
      else lines.add('featureId' in change ? change.featureId : change.feature.id);
    }
  }
  for (const id of lines) edits.push({ before: doc.lines[id]?.points ?? null, after: next.doc.lines[id]?.points ?? null });
  return changesOutside(editArea.area, edits);
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  if (action.type === 'set-read-only') return state.readOnly === action.readOnly ? state : { ...state, readOnly: action.readOnly };
  if (action.type === 'set-edit-area') return { ...state, editArea: action.editArea };
  const next = reduce(state, action);
  // Every edit, whichever tool it comes from, becomes a pending transaction. So this one check covers them all.
  if (next.pending !== state.pending && !LOADING.has(action.type)) {
    if (state.readOnly) return state;
    if (!ANYWHERE.has(action.type) && reachesOutside(state, next)) return { ...state, refused: state.refused + 1 };
  }
  // Opening a drawing starts from a clean state, but these belong to the person and not to the drawing's edits.
  const { readOnly, editArea, refused } = state;
  return next.readOnly === readOnly && next.editArea === editArea ? next : { ...next, readOnly, editArea, refused };
}

function reduce(state: EditorState, action: Exclude<EditorAction, { type: 'set-read-only' | 'set-edit-area' }>): EditorState {
  switch (action.type) {
    case 'begin':
      // Kept edits come back whole. Layers they do not cover load from the engine afterwards.
      return {
        ...initialEditorState,
        showVertexPoints:state.showVertexPoints,
        drawingId: action.drawingId,
        session: action.session ?? '',
        doc: action.draft?.doc ?? emptyDocument(),
        pending: action.pending ?? [],
        dirty: !!action.draft?.savedAt,
        restoredFrom: action.draft?.savedAt ?? null,
      };

    case 'load-layer':
      return state.drawingId
        ? { ...state, doc: loadLayer(state.doc, action.layer, action.data) }
        : state;

    case 'acknowledge': {
      if (state.drawingId !== action.drawingId) return state;
      const saved = new Set(action.operationIds);
      return { ...state, pending: state.pending.filter(edit => !saved.has(edit.operationId)) };
    }

    case 'save-over':
      return rebaseOnto(state, action.type, action.saved, action.doc ?? state.doc);

    case 'commit-document':
      return commit(state, action.type, action.doc, action.selection ?? emptySelection(), action.tag);

    case 'revert': {
      const whole = withLayersFrom(state.doc, action.extracted);
      const { doc, pending } = commit({ ...state, doc: whole }, action.type, action.extracted);
      return {
        ...initialEditorState,
        drawingId: state.drawingId,
        session: state.session,
        tool: state.tool,
        drawMode: state.drawMode,
        doc,
        pending,
      };
    }




    case 'begin-edge-trace': {
      if(!state.doc.lines[action.id]) return state;
      return {...state,tool:'trace-edge',edgeTrace:{id:action.id,start:null,end:null,points:[],smooth:false},
        draft:[],replica:null,cutStart:null,culEditingId:null,culRepairing:false,culEditApproaches:false,
        selection:{lineIds:[action.id],vertices:{}}};
    }
    case 'trace-whole-edge': {
      const trace=state.edgeTrace,line=trace&&state.doc.lines[trace.id];
      if(state.tool!=='trace-edge'||!trace||!line) return state;
      return {...state,edgeTrace:{...trace,start:0,end:edgePath(line).total,points:[line.points[0]]}};
    }
    case 'trace-edge-point': {
      const trace=state.edgeTrace,line=trace&&state.doc.lines[trace.id];
      if(state.tool!=='trace-edge'||!trace||!line||!action.point.every(Number.isFinite)) return state;
      const path=edgePath(line),at=path.nearest(action.point).distance;
      if(trace.start===null) return {...state,edgeTrace:{...trace,start:at}};
      if(trace.end===null){
        if(Math.abs(at-trace.start)<0.1) return state;
        return {...state,edgeTrace:{...trace,end:at,points:[path.at(trace.start)]}};
      }
      if(trace.points.length>=200) return state;
      const previous=trace.points.at(-1)!;
      if(Math.hypot(...localFrame(previous).toLocal(action.point))<0.05) return state;
      return {...state,edgeTrace:{...trace,points:[...trace.points,action.point]}};
    }
    case 'trace-edge-undo': {
      const trace=state.edgeTrace;
      if(!trace) return state;
      const edgeTrace=trace.points.length>1?{...trace,points:trace.points.slice(0,-1)}
        :trace.end!==null?{...trace,end:null,points:[]}: {...trace,start:null};
      return {...state,edgeTrace};
    }
    case 'trace-edge-smooth':
      return state.edgeTrace?{...state,edgeTrace:{...state.edgeTrace,smooth:action.smooth}}:state;
    case 'finish-edge-trace': {
      if(state.tool!=='trace-edge'||!state.edgeTrace||state.edgeTrace.points.length<2) return state;
      const trace=state.edgeTrace,doc=redrawEdgeSection(state.doc,trace,state.localControlCount);
      if(doc===state.doc) return state;
      return {...commit(state, action.type, doc,{lineIds:[trace.id],vertices:{}}),tool:'select',edgeTrace:null};
    }
    case 'set-cul-approach-edit':
      return !action.enabled||(state.tool==='cul-de-sac'&&!state.culEditingId&&state.culPicks.length>0)
        ? {...state,culEditApproaches:action.enabled} : state;
    case 'smooth-local-edges': {
      let doc=state.doc;
      for(const id of action.ids) doc=smoothLocalEdge(doc,id,state.localControlCount);
      return commit(state, action.type, doc);
    }



    case 'auto-edge-detail-drag': {
      const early=state.tool==='cul-de-sac'&&state.culEditApproaches&&!state.culEditingId&&state.culPicks.some(p=>p.lineId===action.id);
      const doc=deformAutomaticDetail(state.doc,action.id,action.from,action.point,state.localControlCount,early);
      const next=commit(state, action.type, doc);
      return early?{...next,culPicks:refreshPickedEdges(doc,state.culPicks)}:next;
    }
    case 'set-vertex-points':
      return {...state,tool:'select',showVertexPoints:action.visible,
        culEditingId:null,culRepairing:false,culEditApproaches:false,edgeTrace:null,draft:[],replica:null,cutStart:null,
        selection:{...state.selection,vertices:{}}};

    case 'editor-map-view':
      return {...state,mapViewRequest:{serial:(state.mapViewRequest?.serial??0)+1,kind:action.kind}};
    case 'set-local-detail':
      return {...state,showLocalDetail:action.visible};
    case 'local-edge-detail-drag':
      return commit(state, action.type, deformEdgeDetail(state.doc,action.id,action.from,action.point,action.radius,state.localControlCount));
    case 'set-local-control-count':
      return Number.isInteger(action.count)&&action.count>=4&&action.count<=24
        ? {...state,localControlCount:action.count} : state;

    case 'local-edge-drag': {
      const early=state.tool==='cul-de-sac'&&state.culEditApproaches&&!state.culEditingId
        &&state.culPicks.some(p=>p.lineId===action.id);
      const doc=deformLocalEdge(state.doc,action.id,action.distance,action.point,state.localControlCount,early);
      const next=commit(state, action.type, doc);
      if(!early||doc===state.doc) return next;
      const culPicks=refreshPickedEdges(doc,state.culPicks);
      return {...next,culPicks};
    }
    case 'add-local-control':
      return commit(state, action.type, addLocalEdgeControl(state.doc,action.id,action.point,state.localControlCount));

    case 'set-tool':
      return { ...state, tool: action.tool, rowOffset:null, edgeTrace:null, culEditingId: null, culRepairing: false, culEditApproaches: false, culPicks: [], culPoints: [], culUndone: [], draft: [], replica: null, roadShift: null, cutStart: null, cornerPicks: [], cornerRadiusFt: '' };

    case 'begin-row-offset': {
      const source = bocOffsetSource(state.doc, action.id);
      if (!source) return state;
      const detected = matchRowApproaches(state.doc, source) ?? detectRowGap(state.doc, source.points);
      return { ...state, tool: 'row-offset', draft: [], rowOffset: { sourceId: source.id,
        gapFt: detected?String(detected.gapFt):'', measurementBasis:detected?'existing-row':undefined, side: detected?.side ?? 1,
        replaceIds: detected?.ids??[] } };
    }
    case 'set-row-field-reference': {
      const gap=referenceGap(action.reference);
      if(state.tool!=='row-offset'||!state.rowOffset||state.rowOffset.measurementBasis==='existing-row'||state.rowOffset.sourceId!==action.sourceId
        ||action.reference.sourceId!==action.sourceId||!gap)return state;
      return {...state,rowOffset:{...state.rowOffset,gapFt:String(gap.feet),reference:action.reference}};
    }
    case 'set-row-offset':
      return state.tool === 'row-offset' && state.rowOffset && action.options.sourceId === state.rowOffset.sourceId
        ? { ...state, rowOffset: action.options } : state;
    case 'toggle-row-offset-target': {
      if (state.tool !== 'row-offset' || !state.rowOffset || state.doc.lines[action.id]?.layer !== 'plat_row_edges') return state;
      const ids=state.rowOffset.replaceIds;
      return {...state,rowOffset:{...state.rowOffset,replaceIds:ids.includes(action.id)?ids.filter(id=>id!==action.id):[...ids,action.id]}};
    }
    case 'apply-row-offset': {
      const result = state.tool === 'row-offset' && state.rowOffset ? applyRowOffset(state.doc, state.rowOffset) : null;
      if (!result) return state;
      return { ...commit(state, action.type, result.doc, {lineIds:[result.id],vertices:{}}),tool:'select',rowOffset:null };
    }

    case 'apply-row-all': {
      const { doc, changed, selected } = rowForAllCurves(state.doc, id => !action.ids || action.ids.includes(id));
      if (!changed.length) return state;
      return { ...commit(state, action.type, doc, { lineIds: selected, vertices: {} }), tool: 'select', rowOffset: null };
    }

    case 'pick-road-shift':
      return state.tool === 'road-shift' ? { ...state, roadShift: { id: action.id, point: action.point } } : state;

    case 'apply-road-shift': {
      if (state.tool !== 'road-shift' || !state.roadShift) return state;
      const { id, point } = state.roadShift;
      const section = prepareRoadShift(state.doc, id, point);
      const shifted = section && shiftRoadSection(state.doc, section, action.target);
      if (!shifted) return state;
      const next = commit(state, action.type, shifted.doc, { lineIds: shifted.selected, vertices: {} });
      return { ...next, tool: 'select', roadShift: null };
    }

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

    case 'select-lines':
      return { ...state, selection: { lineIds: action.ids.filter(id => state.doc.lines[id]), vertices: {} } };

    case 'select-vertex': {
      const groups=culDeSacOwners(state.doc).get(action.lineId);
      if(groups?.length===1&&!state.showVertexPoints){
        const id=groups[0];
        return culDeSacEdit(state.doc,id)
          ? editorReducer(state,{type:'begin-cul-edit',id})
          : {...state,selection:{lineIds:[id],vertices:{}}};
      }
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


    case 'select-vertices': {
      if(state.showVertexPoints) return {...state,selection:action.additive
        ? {lineIds:state.selection.lineIds,vertices:mergeVertices(state.selection.vertices,action.vertices)}
        : {lineIds:[],vertices:action.vertices}};
      const managed=culDeSacOwners(state.doc);
      const groupLines=[...new Set(Object.keys(action.vertices).flatMap(id=>managed.get(id)??[]))];
      const vertices=rawVertices(state.doc,action.vertices);
      return {
        ...state,
        selection: action.additive
          ? {lineIds:[...new Set([...state.selection.lineIds,...groupLines])],
            vertices:mergeVertices(state.selection.vertices,vertices)}
          : {lineIds:groupLines,vertices},
      };
    }

    case 'clear-selection':
      return state.selection.lineIds.length || selectedVertexCount(state.selection)
        ? { ...state, selection: emptySelection() }
        : state;

    case 'edit-saved-curve':
      return commit(state, action.type, changeSavedCurve(state.doc, action.id, action.slot, action.change), { lineIds: [action.id], vertices: {} });

    case 'translate':
      // Centerline displacement must go through the linked road-section operation.
      if (Object.entries(action.vertices).some(([id, indexes]) => indexes.length && state.doc.lines[id] && isRoadCenter(state.doc.lines[id]))) return state;
      if(state.showVertexPoints) return commit(state, action.type, moveRawEdgeVertices(state.doc,action.vertices,action.dLng,action.dLat,action.anchor));
      return commit(state, action.type, translateVertices(state.doc, rawVertices(state.doc,action.vertices), action.dLng, action.dLat, action.anchor));

    case 'insert-vertex': {
      if(!state.showVertexPoints&&culDeSacOwners(state.doc).has(action.lineId)) return state;
      const doc = insertVertex(state.doc, action.lineId, action.after, action.point);
      return commit(state, action.type, doc, { lineIds: state.selection.lineIds, vertices: { [action.lineId]: [action.after + 1] } });
    }

    case 'delete-selection': {
      const { lineIds, vertices } = state.selection;
      if (selectedVertexCount(state.selection)) return deletePoints(state, action.type, vertices);
      return commit(state, action.type, removeLines(state.doc, lineIds), emptySelection());
    }

    case 'delete-vertex': {
      // Deleting a vertex that is part of the selection deletes the whole selected set.
      const selected = state.selection.vertices[action.lineId]?.includes(action.index);
      return deletePoints(state, action.type, selected ? state.selection.vertices : { [action.lineId]: [action.index] });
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
      return { ...commit(state, action.type, doc, { lineIds: [id], vertices: {} }), tool: 'select', replica: null };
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
      return { ...commit(state, action.type, doc, { lineIds, vertices: {} }), tool: 'select', replica: null };
    }



    case 'begin-cul-repair':
    case 'begin-cul-edit': {
      const recover=action.type==='begin-cul-repair';
      const saved=culDeSacEdit(state.doc,action.id,recover);
      if(!saved) return state;
      return {...state,tool:'cul-de-sac',culEditApproaches:false,culRepairing:recover,culEditingId:action.id,culPicks:saved.picks,
        culPoints:saved.clicks,culUndone:[],culOptions:saved.options,cutStart:null,cornerPicks:[],replica:null,draft:[]};
    }
    case 'cul-move-point': {
      if(state.tool!=='cul-de-sac' || state.culPoints.length!==3 || action.index<0 || action.index>=3) return state;
      const fit=fitCulDeSac(state.doc,state.culPicks,state.culPoints,state.culOptions,state.culEditingId,state.culRepairing);
      const controls=fit.bulbPoints.length===3?fit.bulbPoints:state.culPoints;
      return {...state,culPoints:controls.map((p,i)=>i===action.index?action.point:p),
        culOptions:{...state.culOptions,bulbFt:''}};
    }
    case 'cul-move-center': {
      if(state.tool!=='cul-de-sac') return state;
      const fit=fitCulDeSac(state.doc,state.culPicks,state.culPoints,state.culOptions,state.culEditingId,state.culRepairing);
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
      if (state.culEditApproaches || state.tool !== 'cul-de-sac' || state.culPicks.length >= 2 || state.culPicks.some(p=>p.lineId===action.pick.lineId)) return state;
      return { ...state, culPicks: [...state.culPicks,action.pick], culUndone: [] };
    case 'cul-point':
      return !state.culEditApproaches && state.tool==='cul-de-sac' && state.culPicks.length===2 && state.culPoints.length<3
        ? { ...state, culPoints:[...state.culPoints,action.point], culUndone:[] } : state;
    case 'cul-options':
      return { ...state, culOptions:action.options };
    case 'cul-back': {
      const point=state.culPoints.at(-1),pick=state.culPicks.at(-1);
      if(point) return {...state,culPoints:state.culPoints.slice(0,-1),culUndone:[...state.culUndone,{point}]};
      if(state.culEditingId||!pick) return state;
      return {...state,culEditApproaches:false,culPicks:state.culPicks.slice(0,-1),culUndone:[...state.culUndone,{pick}]};
    }
    case 'cul-redo': {
      const last=state.culUndone.at(-1);
      if(state.tool!=='cul-de-sac'||!last) return state;
      const culUndone=state.culUndone.slice(0,-1);
      if('point' in last) return {...state,culPoints:[...state.culPoints,last.point],culUndone};
      // The edge may have been edited or removed since it was picked.
      if(!state.doc.lines[last.pick.lineId]) return {...state,culUndone:[]};
      return {...state,culPicks:[...state.culPicks,...refreshPickedEdges(state.doc,[last.pick])],culUndone};
    }
    case 'apply-cul': {
      const result = !state.culEditApproaches && state.tool==='cul-de-sac' && fitCulDeSac(state.doc,state.culPicks,state.culPoints,state.culOptions,state.culEditingId,state.culRepairing).apply?.();
      if (!result) return state;
      return { ...commit(state, action.type, result.doc,{lineIds:result.selected,vertices:{}}),tool:'select',culEditingId:null,culRepairing:false,culEditApproaches:false,culPicks:[],culPoints:[],culUndone:[] };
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
      const next = commit(state, action.type, result.doc, { lineIds: result.selected, vertices: {} });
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
      return { ...commit(state, action.type, doc, { lineIds, vertices: {} }), tool: 'select' };
    }

    case 'split-line':
      return commit(state, action.type, splitAtSegment(state.doc, action.lineId, action.segment), emptySelection());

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
      const managed=culDeSacOwners(doc);
      for (const id of ids) {
        const line = doc.lines[id];
        if (line && (!managed.has(id)||state.showVertexPoints)) doc = setLinePoints(doc, id, smoothCurve(line.points));
      }
      return commit(state, action.type, doc, { lineIds: state.selection.lineIds, vertices: {} });
    }

    case 'undo':
      return withPickedEdges(undo(state));

    case 'redo':
      return withPickedEdges(redo(state));

    case 'mark-exported':
      // Edits made while the export ran are not in the file.
      return revisionOf(state.doc) === action.revision ? { ...state, dirty: false } : state;
  }
}

function finishDraft(state: EditorState): EditorState {
  if (state.drawMode === 'arc' && state.draft.length < 3) return state;
  const points = sketchPath(state.draft, state.drawMode, state.radiusCurve);
  if (state.drawMode === 'radius' && points.length < 2) return state;
  if (points.length < 2) return { ...state, draft: [] };
  const { doc, id } = addLine(state.doc, { layer: MANUAL_LAYER, points, properties: (state.drawMode === 'arc' || state.drawMode === 'radius') ? { corner_fit_arcs: [points] } : {}, manual: true });
  return { ...commit(state, 'finish-draft', doc, { lineIds: [id], vertices: {} }), tool: 'select', draft: [] };
}
