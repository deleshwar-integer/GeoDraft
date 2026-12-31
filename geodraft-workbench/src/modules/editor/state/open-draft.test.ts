import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyTransactions, DraftConflict, type DraftTransaction } from '../../../../shared/draft/draft-transactions';
import { revisionOf } from '../../../../shared/draft/draft-document';
import { addLine, emptyDocument, setLayerLines, translateVertices } from '../lib/document-ops';
import { keepUnsent, keepUnsentFor, readUnsent } from '../lib/draft-storage';
import { drawing } from '../lib/test-drawing';
import type { EditorDocument, EditorLine } from '../lib/types';
import { editorReducer, initialEditorState, type EditorState } from './editor-reducer';
import { openDraft } from './open-draft';

const RUN = 'a'.repeat(32);
const ID = 'road_left_edges:1';
const line = (layer: EditorLine['layer'], y: number, id?: string) => ({ id, layer, points: [[0, y], [1, y]] as EditorLine['points'], properties: {}, manual: false });
const base = setLayerLines(setLayerLines(emptyDocument(), 'road_left_edges', [line('road_left_edges', 0, ID)]),
  'road_right_edges', [line('road_right_edges', 5, 'road_right_edges:1')]);

/** The saved drafts of one run, answering as the server does. */
function fakeServer() {
  const saved: DraftTransaction[] = [];
  const at = (revision: number) => applyTransactions(base, saved.slice(0, revision));
  const server = { saved, down: false, at, refuses: 0 };
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (server.down) throw new TypeError('Failed to fetch');
    const url = new URL(path, 'http://localhost');
    const summary = () => ({ revision: saved.length, savedAt: saved.length ? '2026-12-16T10:00:00.000Z' : null });
    if (options?.method !== 'POST') {
      const revision = url.searchParams.get('revision');
      if (Number(revision) > saved.length) return Response.json({ error: 'gone' }, { status: 404 });
      return Response.json({ ...summary(), reverted: false, document: revision !== null ? at(Number(revision)) : saved.length ? at(saved.length) : null });
    }
    if (server.refuses) return Response.json({ error: 'Sara is editing this drawing.' }, { status: server.refuses });
    const { transactions } = JSON.parse(String(options.body)) as { transactions: DraftTransaction[] };
    const known = () => new Set(saved.map(edit => edit.operationId));
    const fresh = transactions.filter(edit => !known().has(edit.operationId));
    let status = 200;
    try {
      applyTransactions(at(saved.length), fresh);
      saved.push(...fresh);
    } catch (error) {
      if (!(error instanceof DraftConflict)) throw error;
      status = 409;
    }
    return Response.json({ ...summary(), acknowledged: transactions.map(edit => edit.operationId).filter(id => known().has(id)) }, { status });
  });
  return server;
}

/** A browser session that has opened the engine's lines. */
const session = (name: string, doc: EditorDocument = base): EditorState =>
  editorReducer(initialEditorState, { type: 'begin', drawingId: RUN, session: name, draft: { doc, savedAt: null } });
const move = (state: EditorState, dLat: number, id = ID) => editorReducer(state, { type: 'translate', vertices: { [id]: [0] }, dLng: 0, dLat });

beforeEach(() => {
  const items = new Map<string, string>();
  // Object.keys on the real localStorage lists the stored keys.
  vi.stubGlobal('localStorage', new Proxy({
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    removeItem: (key: string) => { items.delete(key); },
  }, {
    ownKeys: () => [...items.keys()],
    getOwnPropertyDescriptor: (_target, key) => items.has(String(key)) ? { enumerable: true, configurable: true } : undefined,
  }));
});
afterEach(() => {
  keepUnsentFor('');
  vi.unstubAllGlobals();
});

describe('opening a draft', () => {
  it('starts from the engine lines when nothing was ever saved', async () => {
    fakeServer();
    expect(await openDraft(RUN, 'new')).toMatchObject({ draft: null, pending: [], conflict: false, unusable: false });
  });

  it('sends edits an earlier session could not, then opens the saved drawing with them', async () => {
    const server = fakeServer();
    const left = move(move(session('old'), 1), 1);
    keepUnsent(RUN, 'old', left.pending);
    const opened = await openDraft(RUN, 'new');
    expect(server.saved).toHaveLength(2);
    expect(drawing(opened.draft!.doc)).toEqual(drawing(left.doc));
    expect(opened.pending).toEqual([]);
    expect(readUnsent()).toEqual([]);
  });

  it('does not save an edit twice when only its answer was lost', async () => {
    const server = fakeServer();
    const left = move(session('old'), 1);
    server.saved.push(...left.pending);
    keepUnsent(RUN, 'old', left.pending);
    const opened = await openDraft(RUN, 'new');
    expect(server.saved).toHaveLength(1);
    expect(opened).toMatchObject({ pending: [], conflict: false });
  });

  it('keeps unsent edits and asks, when the drawing was changed elsewhere meanwhile', async () => {
    const server = fakeServer();
    const left = move(session('old'), 1);
    keepUnsent(RUN, 'old', left.pending);
    server.saved.push(...move(session('other'), 7).pending);
    const opened = await openDraft(RUN, 'new');
    expect(opened.conflict).toBe(true);
    expect(drawing(opened.draft!.doc)).toEqual(drawing(left.doc));
    expect(readUnsent().map(({ key }) => key)).toEqual(opened.takenOver);
    expect(server.saved).toHaveLength(1);

    // Saving this window's drawing over the other one is an ordinary edit on top of it.
    const mine = editorReducer(initialEditorState, { type: 'begin', drawingId: RUN, session: 'new', draft: opened.draft, pending: opened.pending });
    const kept = editorReducer(mine, { type: 'save-over', saved: server.at(1) });
    expect(drawing(kept.doc)).toEqual(drawing(left.doc));
    expect(drawing(applyTransactions(server.at(1), kept.pending))).toEqual(drawing(left.doc));
  });

  it('fails without an answer, so that nothing is edited on a guess', async () => {
    const server = fakeServer();
    server.down = true;
    keepUnsent(RUN, 'old', move(session('old'), 1).pending);
    await expect(openDraft(RUN, 'new')).rejects.toThrow('Failed to fetch');
    expect(readUnsent()).toHaveLength(1);
  });

  it('opens the saved drawing and says so, when kept edits fit on nothing the server has', async () => {
    fakeServer();
    const later = move(move(session('old'), 1), 1);
    keepUnsent(RUN, 'old', later.pending.slice(1));
    expect(await openDraft(RUN, 'new')).toMatchObject({ draft: null, conflict: false, unusable: true });
    expect(readUnsent()).toHaveLength(1);
  });

  it('is not held up by another run whose edits cannot be sent', async () => {
    fakeServer();
    keepUnsent('b'.repeat(32), 'old', [{ operationId: 'old:9', operation: 'translate', baseRevision: 8, changes: [] }]);
    expect(await openDraft(RUN, 'new')).toMatchObject({ conflict: false, unusable: false });
    expect(readUnsent()).toHaveLength(1);
  });

  describe('a drawing the browser kept whole, from before drafts were saved on the server', () => {
    // Those drawings numbered every line, and had only the layers that were shown.
    let old = setLayerLines(emptyDocument(), 'road_left_edges', [line('road_left_edges', 0)]);
    old = translateVertices(old, { l1: [0] }, 0, 3);
    old = addLine(old, { layer: 'observed_road_edges', points: [[8, 8], [9, 9]], properties: {}, manual: true }).doc;
    beforeEach(() => localStorage.setItem(`geodraft:draft:${RUN}`, JSON.stringify({ savedAt: '2026-12-01T10:00:00.000Z', doc: old })));

    it('becomes the first saved edit, and leaves the layers it did not have alone', async () => {
      fakeServer();
      const opened = await openDraft(RUN, 'new');
      expect(opened).toMatchObject({ conflict: false, draft: { savedAt: '2026-12-01T10:00:00.000Z' } });
      expect(opened.draft!.doc.lines.l1.points[0]).toEqual([0, 3]);
      expect(opened.draft!.doc.lines.l2.manual).toBe(true);
      expect(opened.draft!.doc.lines['road_right_edges:1']).toEqual(base.lines['road_right_edges:1']);
      expect(opened.draft!.doc.lines[ID]).toBeUndefined();
      expect(applyTransactions(base, JSON.parse(JSON.stringify(opened.pending)))).toEqual(opened.draft!.doc);
    });

    it('is a conflict when the server already has edits for the run', async () => {
      const server = fakeServer();
      server.saved.push(...move(session('other'), 7).pending);
      expect(await openDraft(RUN, 'new')).toMatchObject({ conflict: true });
    });
  });
});

describe('edits waiting for the server', () => {
  it('include undo and redo, and leave the list once acknowledged', () => {
    let state = move(session('s'), 1);
    state = editorReducer(editorReducer(state, { type: 'undo' }), { type: 'redo' });
    expect(state.pending.map(({ operation, baseRevision }) => [operation, baseRevision])).toEqual([['translate', 0], ['undo', 1], ['redo', 2]]);
    expect(drawing(applyTransactions(base, state.pending))).toEqual(drawing(state.doc));
    expect(revisionOf(state.doc)).toBe(3);
    const ids = state.pending.slice(0, 2).map(edit => edit.operationId);
    expect(editorReducer(state, { type: 'acknowledge', drawingId: 'b', operationIds: ids })).toBe(state);
    expect(editorReducer(state, { type: 'acknowledge', drawingId: RUN, operationIds: ids }).pending).toHaveLength(1);
  });

  it('include going back to the extracted lines', () => {
    const edited = move(move(session('s'), 1), 2, 'road_right_edges:1');
    const state = editorReducer(edited, { type: 'revert', extracted: base });
    expect(drawing(state.doc)).toEqual(drawing(base));
    expect(drawing(applyTransactions(base, state.pending))).toEqual(drawing(base));
    expect(state.pending.at(-1)!.operation).toBe('revert');
  });

  it('do not change when an edit makes no difference', () => {
    const state = session('s');
    expect(move(state, 0)).toBe(state);
    expect(editorReducer(state, { type: 'commit-document', doc: structuredClone(state.doc) })).toBe(state);
  });
});

describe('an edit from another tool', () => {
  it('is one undo step and keeps its tag through undo and redo', () => {
    const doc = translateVertices(base, { [ID]: [0] }, 0, 2);
    let state = editorReducer(session('s'), { type: 'commit-document', doc, tag: 'entry-7' });
    expect(drawing(state.doc)).toEqual(drawing(doc));
    expect(state.past.map(edit => edit.tag)).toEqual(['entry-7']);
    state = editorReducer(state, { type: 'undo' });
    expect(state.past).toEqual([]);
    expect(state.future.map(edit => edit.tag)).toEqual(['entry-7']);
    expect(editorReducer(state, { type: 'redo' }).past.map(edit => edit.tag)).toEqual(['entry-7']);
  });
});

describe('engine lines that arrive after a line was drawn in their layer', () => {
  it('join the drawn line', () => {
    const { doc } = addLine(base, { layer: 'observed_road_edges', points: [[0, 0], [1, 1]], properties: {}, manual: true });
    const drawn = editorReducer(session('s'), { type: 'commit-document', doc });
    const state = editorReducer(drawn, { type: 'load-layer', layer: 'observed_road_edges', data: { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[3, 3], [4, 4]] } },
    ] } });
    expect(Object.values(state.doc.lines).filter(item => item.layer === 'observed_road_edges').map(item => item.id).sort())
      .toEqual(['l1', 'observed_road_edges:1']);
  });
});

describe('several people', () => {
  it.each([423, 403])('keeps earlier edits in the browser while the server refuses them (%i), and sends them later', async status => {
    const server = fakeServer();
    keepUnsent(RUN, 'old', move(session('old'), 1).pending);
    server.refuses = status;
    expect(await openDraft(RUN, 'new')).toMatchObject({ draft: null, pending: [], conflict: false, unusable: false, held: 'Sara is editing this drawing.' });
    expect(readUnsent()).toHaveLength(1);
    server.refuses = 0;
    expect(await openDraft(RUN, 'newer')).toMatchObject({ held: null });
    expect(server.saved).toHaveLength(1);
    expect(readUnsent()).toEqual([]);
  });

  it('never sends the unsent edits of someone else who used this browser', () => {
    const { pending } = move(session('old'), 1);
    keepUnsentFor('sara');
    keepUnsent(RUN, 'old', pending);
    keepUnsentFor('tom');
    expect(readUnsent()).toEqual([]);
    keepUnsentFor('sara');
    expect(readUnsent()).toMatchObject([{ drawingId: RUN, transactions: pending }]);
  });

  it('changes nothing in a read-only drawing, but still loads it', () => {
    const edited = move(session('s'), 1);
    const state = editorReducer(edited, { type: 'set-read-only', readOnly: true });
    expect(move(state, 1)).toBe(state);
    for (const type of ['undo', 'delete-selection'] as const) {
      expect(editorReducer({ ...state, selection: { lineIds: [ID], vertices: {} } }, { type }).doc).toBe(state.doc);
    }
    expect(editorReducer(state, { type: 'revert', extracted: base })).toBe(state);
    const other = editorReducer(state, { type: 'begin', drawingId: RUN, session: 't', draft: { doc: base, savedAt: null } });
    expect(other).toMatchObject({ readOnly: true, pending: [] });
    expect(other.doc).toBe(base);
    expect(move(editorReducer(other, { type: 'set-read-only', readOnly: false }), 1).pending).toHaveLength(1);
  });
});
