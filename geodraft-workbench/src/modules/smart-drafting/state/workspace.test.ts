import { describe, expect, it } from 'vitest';
import { applyTransactions } from '../../../../shared/draft/draft-transactions';
import { editorReducer } from '../../editor/state/editor-reducer';
import { draftedObjects, outlinesFromCollection } from '../adapter/document';
import { testWorkspace } from './test-workspace';

const BUILDING = 'engineering_buildings:1';

describe('drafting workspace', () => {
  it('stores a copied line in the editor\'s document as one undo step with a readable tag', () => {
    const t = testWorkspace(), before = t.doc();
    t.type('CO'); t.click([25, 0]); t.type(''); t.click([0, 0], [0, 50]); t.type('');
    const id = t.doc().order.at(-1)!;
    expect(t.doc().lines[id]).toMatchObject({ layer: 'road_left_edges', manual: true });
    expect(t.metres(id)).toEqual([[0, 50], [50, 50], [100, 50]]);
    expect(t.state().past.at(-1)).toMatchObject({ operation: 'commit-document', tag: '1 line copied · COPY, checks passed' });
    expect(t.doc().lines[t.first]).toBe(before.lines[t.first]);
    t.type('U');
    expect(t.last()).toBe('Undone: 1 line copied');
    expect(t.doc().order).toEqual(before.order);
    t.type('REDO');
    expect(t.metres(id)).toEqual([[0, 50], [50, 50], [100, 50]]);
  });

  it('changes one vertex and keeps every other coordinate exactly', () => {
    const t = testWorkspace(), before = t.doc().lines[t.first].points;
    t.workspace.session.startGrip({ id: t.first, kind: 'vertex', index: 1 });
    t.click([50, -2]);
    const after = t.doc().lines[t.first].points;
    expect(t.metres(t.first)).toEqual([[0, 0], [50, -2], [100, 0]]);
    expect([after[0], after[2]]).toEqual([before[0], before[2]]);
  });

  it('does nothing at all when a command is cancelled', () => {
    const t = testWorkspace(), before = t.state();
    t.type('M'); t.click([25, 0]); t.type(''); t.click([0, 0]);
    expect(t.workspace.session.busy).toBe(true);
    t.workspace.session.escape();
    expect(t.state()).toBe(before);
  });

  it('keeps an edited building next to the extracted one, and gives it back on undo', () => {
    const t = testWorkspace();
    t.type('M'); t.click([24, 20]); t.type(''); t.click([0, 0], [5, 0]);
    expect(draftedObjects(t.doc())).toMatchObject([{ id: BUILDING, layer: 'engineering_buildings', properties: { use: 'house' } }]);
    expect(t.metres(BUILDING)[0]).toEqual([25, 20]);
    expect(t.workspace.original().get(BUILDING)!.points).not.toEqual(t.doc().drafting![BUILDING].points);
    t.type('U');
    expect(draftedObjects(t.doc())).toEqual([]);
    expect(t.metres(BUILDING)[0]).toEqual([20, 20]);
  });

  it('marks an erased building as removed and leaves the others their numbers', () => {
    const t = testWorkspace();
    t.type('E'); t.click([24, 20]); t.type('');
    expect(draftedObjects(t.doc())).toMatchObject([{ id: BUILDING, removed: true }]);
    expect(t.workspace.drawing().get(BUILDING)).toBeUndefined();
    expect(t.metres('engineering_buildings:2')[0]).toEqual([60, 20]);
  });

  it('protects the DA boundary until its layer is unlocked, and never lets it go', () => {
    const t = testWorkspace();
    expect(t.workspace.layerLocked('boundary')).toBe(true);
    t.workspace.toggleLock('boundary');
    t.type('E'); t.click([0, -500]); t.type('');
    expect(t.workspace.drawing().get('boundary:1')).toBeDefined();
    expect(t.workspace.session.getState().history.map(item => item.text)).toContain('The DA boundary cannot be removed.');
    expect(draftedObjects(t.doc())).toEqual([]);
  });

  it('numbers new objects on their own and removes them without a trace', () => {
    const t = testWorkspace(), measure = (y: number) => { t.type('DAL'); t.click([0, y], [30, y], [10, y + 5]); };
    measure(100); measure(120);
    expect(draftedObjects(t.doc()).map(item => item.id)).toEqual(['dimension:1', 'dimension:2']);
    expect(draftedObjects(t.doc())[0].properties.measured_m).toBeCloseTo(30, 3);
    t.type('E'); t.click([15, 105]); t.type('');
    expect(draftedObjects(t.doc()).map(item => item.id)).toEqual(['dimension:2']);
  });

  it('writes a journal that builds the same drawing again', () => {
    const t = testWorkspace(), opened = t.doc();
    t.type('CO'); t.click([25, 0]); t.type(''); t.click([0, 0], [0, 50]); t.type('');
    t.type('M'); t.click([24, 20]); t.type(''); t.click([0, 0], [5, 0]);
    t.type('E'); t.click([64, 20]); t.type('');
    const again = applyTransactions(opened, t.state().past);
    expect(again.drafting).toEqual(t.doc().drafting);
    expect(again.lines).toEqual(t.doc().lines);
  });

  it('follows edits that were made in the Edit step', () => {
    const t = testWorkspace();
    t.set(editorReducer(editorReducer(t.state(), { type: 'select-line', id: t.second, additive: false }), { type: 'delete-selection' }));
    expect(t.workspace.drawing().get(t.second)).toBeUndefined();
    expect(t.workspace.drawing().get(t.first)).toBeDefined();
  });

  it('shows a hidden layer when a line is drawn on it', () => {
    const t = testWorkspace();
    t.workspace.setLayer('plat_boc_edges');
    expect(t.shown).toEqual(['plat_boc_edges']);
  });
});

describe('outlines of the run', () => {
  it('number only outer rings, the way the DXF export does', () => {
    const ring = (x: number) => [[x, 0], [x + 1, 0], [x + 1, 1], [x, 0]];
    const lines = outlinesFromCollection('engineering_buildings', { type: 'FeatureCollection', features: [
      { type: 'Feature', properties: null, geometry: { type: 'Polygon', coordinates: [ring(0), ring(0.2)] } },
      { type: 'Feature', properties: null, geometry: null as never },
      { type: 'Feature', properties: null, geometry: { type: 'MultiPolygon', coordinates: [[ring(5)], [ring(9)]] } },
    ] });
    expect(lines.map(line => [line.id, line.points[0][0]])).toEqual([['engineering_buildings:1', 0], ['engineering_buildings:3', 5], ['engineering_buildings:4', 9]]);
  });
});
