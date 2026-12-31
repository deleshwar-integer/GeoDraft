import type { FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { StoredDraft } from '../lib/draft-storage';
import { drawing } from '../lib/test-drawing';
import { editorReducer, initialEditorState, type EditorAction, type EditorState } from './editor-reducer';

const lines = (...paths: number[][][]): FeatureCollection => ({
  type: 'FeatureCollection',
  features: paths.map(coordinates => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } })),
});

function run(actions: EditorAction[], from: EditorState = initialEditorState) {
  return actions.reduce(editorReducer, from);
}

function loaded() {
  return run([
    { type: 'begin', drawingId: 'r1', draft: null },
    { type: 'load-layer', layer: 'road_left_edges', data: lines([[0, 0], [1, 0], [2, 0]], [[0, 5], [1, 5]]) },
    { type: 'load-layer', layer: 'observed_road_edges', data: lines() },
  ]);
}

const firstId = (state: EditorState) => state.doc.order[0];

describe('editor reducer', () => {
  it('places the other three corners as one undoable edit', () => {
    const original = loaded();
    const id = firstId(original);
    const preview = run([
      { type: 'begin-replica', id, mode: 'intersection' },
      { type: 'replica-point', point: [0, 0] },
      { type: 'replica-point', point: [1, 0] },
      { type: 'replica-point', point: [0, 1] },
    ], original);
    expect(preview.doc).toBe(original.doc);
    const applied = run([{ type: 'apply-intersection-copies' }], preview);
    expect(applied.doc.order).toHaveLength(original.doc.order.length + 3);
    expect(applied.selection.lineIds).toHaveLength(3);
    expect(applied.doc.lines[id]).toBe(original.doc.lines[id]);
    expect(drawing(run([{ type: 'undo' }], applied).doc)).toEqual(drawing(original.doc));

    const partial = run([
      { type: 'toggle-intersection-copy', index: 1 },
      { type: 'apply-intersection-copies' },
    ], preview);
    expect(partial.doc.order).toHaveLength(original.doc.order.length + 2);
  });


  it('loads layers into a clean document', () => {
    const state = loaded();
    expect(state.doc.order).toHaveLength(2);
    expect(state.doc.layers).toEqual(['road_left_edges', 'observed_road_edges']);
    expect(state.dirty).toBe(false);
    expect(state.past).toEqual([]);
  });

  it('ignores layer data when no run is open', () => {
    expect(editorReducer(initialEditorState, { type: 'load-layer', layer: 'road_left_edges', data: lines() })).toBe(initialEditorState);
  });

  it('moves selected vertices, then undoes and redoes the move', () => {
    const id = firstId(loaded());
    let state = run([
      { type: 'select-vertex', lineId: id, index: 1, additive: false },
      { type: 'translate', vertices: { [id]: [1] }, dLng: 0, dLat: 0.5 },
    ], loaded());
    expect(state.doc.lines[id].points[1]).toEqual([1, 0.5]);
    expect(state.dirty).toBe(true);
    state = editorReducer(state, { type: 'undo' });
    expect(state.doc.lines[id].points[1]).toEqual([1, 0]);
    state = editorReducer(state, { type: 'redo' });
    expect(state.doc.lines[id].points[1]).toEqual([1, 0.5]);
  });

  it('clears the redo stack after a new edit', () => {
    const id = firstId(loaded());
    const state = run([
      { type: 'translate', vertices: { [id]: [0] }, dLng: 1, dLat: 0 },
      { type: 'undo' },
      { type: 'translate', vertices: { [id]: [2] }, dLng: 1, dLat: 0 },
    ], loaded());
    expect(state.future).toEqual([]);
    expect(state.past).toHaveLength(1);
  });

  it('keeps at most 100 undo steps', () => {
    const id = firstId(loaded());
    const nudge: EditorAction = { type: 'translate', vertices: { [id]: [0] }, dLng: 0.001, dLat: 0 };
    const state = run(Array.from({ length: 120 }, () => nudge), loaded());
    expect(state.past).toHaveLength(100);
  });

  it('selects lines additively and toggles them off', () => {
    const [a, b] = loaded().doc.order;
    const state = run([
      { type: 'select-line', id: a, additive: false },
      { type: 'select-line', id: b, additive: true },
      { type: 'select-line', id: a, additive: true },
    ], loaded());
    expect(state.selection.lineIds).toEqual([b]);
  });

  it('deletes selected vertices, or whole lines when only lines are selected', () => {
    const [a, b] = loaded().doc.order;
    const vertices = run([
      { type: 'select-vertices', vertices: { [a]: [0, 1] }, additive: false },
      { type: 'delete-selection' },
    ], loaded());
    expect(vertices.doc.order).toEqual([b]);
    expect(vertices.doc.lines[a]).toBeUndefined();

    const whole = run([{ type: 'select-line', id: a, additive: false }, { type: 'delete-selection' }], loaded());
    expect(whole.doc.order).toEqual([b]);
    expect(whole.selection).toEqual({ lineIds: [], vertices: {} });
  });

  it('keeps a line selected after some of its points are deleted', () => {
    const [a] = loaded().doc.order;
    const state = run([
      { type: 'select-vertices', vertices: { [a]: [1] }, additive: false },
      { type: 'delete-selection' },
    ], loaded());
    expect(state.doc.lines[a].points).toEqual([[0, 0], [2, 0]]);
    expect(state.selection).toEqual({ lineIds: [a], vertices: {} });
  });

  it('deletes the whole selected set when a selected vertex is deleted', () => {
    const [a] = loaded().doc.order;
    const state = run([
      { type: 'select-vertices', vertices: { [a]: [0, 1] }, additive: false },
      { type: 'delete-vertex', lineId: a, index: 1 },
    ], loaded());
    expect(state.doc.lines[a]).toBeUndefined();
  });

  it('inserts a vertex and selects it', () => {
    const [a] = loaded().doc.order;
    const state = editorReducer(loaded(), { type: 'insert-vertex', lineId: a, after: 0, point: [0.5, 0.2] });
    expect(state.doc.lines[a].points[1]).toEqual([0.5, 0.2]);
    expect(state.selection.vertices).toEqual({ [a]: [1] });
  });

  it('cuts a line at a segment', () => {
    const [a] = loaded().doc.order;
    const state = editorReducer(loaded(), { type: 'split-line', lineId: a, segment: 0 });
    expect(state.doc.lines[a].points).toEqual([[1, 0], [2, 0]]);
  });

  describe('drawing', () => {
    const draw = (mode: 'straight' | 'smooth' | 'arc') => run([
      { type: 'set-tool', tool: 'draw' },
      { type: 'set-draw-mode', mode },
    ], loaded());

    it('finishes a valid drawing and exits the draw tool', () => {
      const state = run([
        { type: 'add-draft-point', point: [0, 0] },
        { type: 'add-draft-point', point: [0.001, 0.001] },
        { type: 'stop-drawing' },
      ], draw('straight'));
      expect(state.tool).toBe('select');
      expect(state.draft).toEqual([]);
      expect(state.doc.lines[state.selection.lineIds[0]].points).toEqual([[0, 0], [0.001, 0.001]]);
    });

    it('exits without adding a line when only one point was placed', () => {
      const state = run([
        { type: 'add-draft-point', point: [0, 0] },
        { type: 'stop-drawing' },
      ], draw('straight'));
      expect(state.tool).toBe('select');
      expect(state.draft).toEqual([]);
      expect(state.doc).toEqual(draw('straight').doc);
    });

    it('adds a straight line to the manual layer and selects it', () => {
      const state = run([
        { type: 'add-draft-point', point: [0, 0] },
        { type: 'add-draft-point', point: [0.001, 0.001] },
        { type: 'add-draft-point', point: [0.001, 0.001] },
        { type: 'finish-draft' },
      ], draw('straight'));
      const id = state.doc.order.at(-1)!;
      expect(state.doc.lines[id]).toMatchObject({ layer: 'observed_road_edges', manual: true, points: [[0, 0], [0.001, 0.001]] });
      expect(state.selection.lineIds).toEqual([id]);
      expect(state.tool).toBe('select');
      expect(state.draft).toEqual([]);
      expect(state.dirty).toBe(true);
    });

    it('densifies a smooth line', () => {
      const state = run([
        { type: 'add-draft-point', point: [0, 0] },
        { type: 'add-draft-point', point: [0.0005, 0.0004] },
        { type: 'add-draft-point', point: [0.001, 0] },
        { type: 'finish-draft' },
      ], draw('smooth'));
      expect(state.doc.lines[state.doc.order.at(-1)!].points.length).toBeGreaterThan(3);
    });

    it('finishes an arc by itself on the third click', () => {
      const state = run([
        { type: 'add-draft-point', point: [0, 0] },
        { type: 'add-draft-point', point: [0.0005, 0.0004] },
        { type: 'add-draft-point', point: [0.001, 0] },
      ], draw('arc'));
      expect(state.draft).toEqual([]);
      expect(state.doc.lines[state.doc.order.at(-1)!].points.length).toBeGreaterThan(8);
    });

    it('does nothing when finishing with fewer than two points', () => {
      const state = run([{ type: 'add-draft-point', point: [0, 0] }, { type: 'finish-draft' }], draw('straight'));
      expect(state.doc.order).toHaveLength(2);
      expect(state.dirty).toBe(false);
    });

    it('removes the last placed point and cancels the draft', () => {
      let state = run([
        { type: 'add-draft-point', point: [0, 0] },
        { type: 'add-draft-point', point: [1, 1] },
        { type: 'undo-draft-point' },
      ], draw('straight'));
      expect(state.draft).toEqual([[0, 0]]);
      state = editorReducer(state, { type: 'cancel-draft' });
      expect(state.draft).toEqual([]);
    });

    it('drops an unfinished draft when the tool or mode changes', () => {
      const state = run([{ type: 'add-draft-point', point: [0, 0] }, { type: 'set-draw-mode', mode: 'arc' }], draw('straight'));
      expect(state.draft).toEqual([]);
    });
  });

  it('smooths the selected line', () => {
    const [a] = loaded().doc.order;
    const before = loaded().doc.lines[a].points.length;
    const state = run([{ type: 'select-line', id: a, additive: false }, { type: 'smooth-selection' }], loaded());
    expect(state.doc.lines[a].points.length).toBeGreaterThan(before);
    expect(state.selection.lineIds).toEqual([a]);
  });

  describe('saved draft', () => {
    const saved = run([
      { type: 'translate', vertices: { 'road_left_edges:1': [0] }, dLng: 5, dLat: 0 },
    ], loaded());
    const draft: StoredDraft = {
      savedAt: '2026-12-08T10:00:00.000Z',
      doc: { ...saved.doc, layers: ['road_left_edges'] },
    };

    it('restores kept edits whole and loads the layers they do not cover from the engine', () => {
      const state = run([
        { type: 'begin', drawingId: 'r1', draft },
        { type: 'load-layer', layer: 'road_right_edges', data: lines([[7, 7], [7, 6]]) },
      ]);
      expect(state.doc.lines['road_left_edges:1'].points[0]).toEqual([5, 0]);
      expect(state.doc.order).toHaveLength(3);
      expect(new Set(state.doc.order).size).toBe(3);
      expect(state.restoredFrom).toBe(draft.savedAt);
      expect(state.dirty).toBe(true);
    });

    it('reverts to the engine lines and forgets the history', () => {
      const state = editorReducer(saved, { type: 'revert', extracted: loaded().doc });
      expect(drawing(state.doc)).toEqual(drawing(loaded().doc));
      expect(state.past).toEqual([]);
      expect(state.dirty).toBe(false);
      expect(state.restoredFrom).toBeNull();
      expect(state.drawingId).toBe('r1');
    });
  });

  it('marks the draft as exported', () => {
    const id = firstId(loaded());
    const edited = run([{ type: 'translate', vertices: { [id]: [0] }, dLng: 1, dLat: 0 }], loaded());
    expect(editorReducer(edited, { type: 'mark-exported', revision: 1 }).dirty).toBe(false);
    // An edit made while the export ran is not in the file.
    const later = run([{ type: 'translate', vertices: { [id]: [0] }, dLng: 1, dLat: 0 }, { type: 'mark-exported', revision: 1 }], edited);
    expect(later.dirty).toBe(true);
  });
});

describe('edits limited to an area', () => {
  // The first line has a vertex at each of 0, 1 and 2. The area holds the first two.
  const limited = () => run([{ type: 'set-edit-area', editArea: { name: 'West', area: [[[-1, -1], [1.5, -1], [1.5, 1], [-1, 1]]] } }], loaded());
  const translate = (state: EditorState, index: number, dLat: number): EditorAction => ({ type: 'translate', vertices: { [firstId(state)]: [index] }, dLng: 0, dLat });

  it('lets the part of a crossing line inside move, and refuses the rest with a count', () => {
    const state = limited(), inside = run([translate(state, 1, 0.5)], state);
    expect([inside.doc.lines[firstId(state)].points[1], inside.refused]).toEqual([[1, 0.5], 0]);
    for (const action of [translate(state, 2, 0.5), translate(state, 1, 5), { type: 'select-line', id: firstId(state), additive: false } as const]) {
      const next = run([action, { type: 'delete-selection' }], state);
      expect([next.doc, next.pending, next.refused > 0]).toEqual([state.doc, [], true]);
    }
  });
  it('lets a crossing line be cut inside', () => {
    const id = firstId(limited()), cut = run([{ type: 'split-line', lineId: id, segment: 0 }], limited());
    expect([cut.refused, cut.pending.length]).toEqual([0, 1]);
  });
  it('always allows undo and redo, and stays while the drawing is opened again', () => {
    const edited = run([translate(loaded(), 2, 0.5)], loaded()), state = run([{ type: 'set-edit-area', editArea: limited().editArea }, { type: 'undo' }], edited);
    expect([state.doc.lines[firstId(state)].points[2], state.refused]).toEqual([[2, 0], 0]);
    expect(run([{ type: 'begin', drawingId: 'r1', draft: null }], state).editArea).toBe(state.editArea);
    const free = run([{ type: 'set-edit-area', editArea: null }], limited());
    expect(run([translate(free, 2, 0.5)], free).pending).toHaveLength(1);
  });
});
