import { describe, expect, it } from 'vitest';
import { editorReducer, initialEditorState, type EditorState } from '../state/editor-reducer';
import { addLine, emptyDocument } from './document-ops';
import { basisOf, checkResult } from './result-basis';
import type { EditorLine } from './types';

const line = (y: number): Omit<EditorLine, 'id'> => ({ layer: 'plat_boc_edges', points: [[0, y], [1, y]], properties: {}, manual: false });
const doc = addLine(addLine(addLine(emptyDocument(), line(0)).doc, line(1)).doc, line(2)).doc;
const start = editorReducer(initialEditorState, { type: 'begin', drawingId: 'r', session: 's', draft: { doc, savedAt: null } });
const move = (state: EditorState, id: string) => editorReducer(state, { type: 'translate', vertices: { [id]: [0] }, dLng: 0, dLat: 1 });

describe('a result that took a while', () => {
  it('is current while the lines it depends on are unchanged', () => {
    const basis = basisOf(start.doc, 'check:1', ['l1', 'l2']);
    expect(checkResult(basis, start.doc)).toEqual({ status: 'CURRENT' });
    expect(checkResult(basis, move(start, 'l3').doc)).toEqual({ status: 'CURRENT' });
  });

  it('is out of date once a line it depends on was edited, also when that edit was undone', () => {
    const basis = basisOf(start.doc, 'check:1', ['l1', 'l2']);
    const edited = move(start, 'l2');
    const conflict = { status: 'CONFLICT', reason: 'Geometry changed during processing', featureIds: ['l2'] };
    expect(checkResult(basis, edited.doc)).toEqual(conflict);
    expect(checkResult(basis, editorReducer(edited, { type: 'undo' }).doc)).toEqual(conflict);
  });

  it('is out of date when a line is gone or is being dragged', () => {
    const basis = basisOf(start.doc, 'check:1', ['l1', 'l2']);
    const removed = editorReducer({ ...start, selection: { lineIds: ['l1'], vertices: {} } }, { type: 'delete-selection' });
    expect(checkResult(basis, removed.doc)).toMatchObject({ status: 'CONFLICT', featureIds: ['l1'] });
    expect(checkResult(basis, start.doc, new Set(['l1']))).toMatchObject({ status: 'CONFLICT', featureIds: ['l1'] });
    expect(checkResult(basis, start.doc, new Set(['l3']))).toEqual({ status: 'CURRENT' });
  });

  it('of the whole drawing is out of date after any edit', () => {
    const basis = basisOf(start.doc, 'export:1');
    expect(checkResult(basis, start.doc)).toEqual({ status: 'CURRENT' });
    expect(checkResult(basis, move(start, 'l3').doc)).toMatchObject({ status: 'CONFLICT', featureIds: ['l3'] });
  });
});
