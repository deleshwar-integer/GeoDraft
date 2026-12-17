import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AnalysisRequest, Condition, Feedback } from '../api/drafting-api';
import { candidate, condition, testWorkspace } from './test-workspace';

/** Answers of the engine, in order. The last one is used for every later request. */
function engine(...replies: Condition[][]) {
  const asked: AnalysisRequest[] = [], feedback: Feedback[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body: unknown = JSON.parse(String(init.body));
    if (url.endsWith('/feedback')) { feedback.push(body as Feedback); return Response.json({}); }
    asked.push(body as AnalysisRequest);
    return Response.json({ revision: 0, conditions: replies[Math.min(asked.length, replies.length) - 1] ?? [], summary: {} });
  });
  return { asked, feedback };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('checks', () => {
  it('report problems in the drawing\'s unit and change nothing', async () => {
    const t = testWorkspace(), before = t.state(), item = condition('c1', [candidate(t.first, [[0, 0], [50, 0.5], [100, 0]])]);
    const { asked } = engine([item]);
    await t.workspace.checks.run('all');
    const { found } = t.workspace.checks.store.get();
    expect(found[0]).toMatchObject({ message: 'A vertex is 1.64 ft away.', explanation: { reason: 'It moves 1.64 ft.' } });
    expect(asked[0].lines.map(line => line.id)).toEqual([t.first, t.second, 'engineering_buildings:1', 'engineering_buildings:2', 'boundary:1']);
    expect(t.state()).toBe(before);
  });

  it('hide findings on hidden layers until the layer is shown', async () => {
    const t = testWorkspace();
    engine([condition('c1', [candidate(t.first, 'remove')])]);
    await t.workspace.checks.run('all');
    expect(t.workspace.checks.open()).toHaveLength(1);
    t.layers[0] = { ...t.layers[0], visible: false };
    t.set({ ...t.state(), doc: { ...t.doc() } });
    expect(t.workspace.checks.open()).toHaveLength(0);
  });

  it('accept a correction as one undo step and record the decision', async () => {
    const t = testWorkspace(), { feedback } = engine([condition('c1', [candidate(t.first, [[0, 0], [50, 0.5], [100, 0]])])]), { checks } = t.workspace;
    await checks.run('all');
    const [item] = checks.store.get().found, before = t.doc().lines[t.first].points;
    expect(checks.accept(item, item.candidates[0])).toBe(true);
    expect(t.metres(t.first)).toEqual([[0, 0], [50, 0.5], [100, 0]]);
    expect(t.state().past).toHaveLength(1);
    expect(t.state().past[0].tag).toContain('VERTEX_SNAP from vertex out of place check, checks passed');
    expect(feedback).toMatchObject([{ decision: 'accepted', condition: 'vertex_outlier', condition_id: 'c1', line_ids: [t.first], operation: t.state().past[0].operationId, validation: { blocked: false } }]);
    t.type('U');
    expect(t.doc().lines[t.first].points).toEqual(before);
  });

  it('reject without touching the drawing, and stay rejected when it is found again', async () => {
    const t = testWorkspace(), { feedback } = engine([condition('c1', [candidate(t.first, [[0, 0], [50, 0.5], [100, 0]])])]), { checks } = t.workspace, before = t.state();
    await checks.run('all');
    const [item] = checks.store.get().found;
    checks.reject(item, item.candidates[0], 'The curb is right');
    expect(t.state()).toBe(before);
    expect(feedback).toMatchObject([{ decision: 'rejected', note: 'The curb is right' }]);
    await checks.run('all');
    expect(checks.open()).toHaveLength(0);
  });

  it('count a correction as adjusted when the same line is edited afterwards', async () => {
    const t = testWorkspace(), { feedback } = engine([condition('c1', [candidate(t.first, [[0, 0], [50, 0.5], [100, 0]])])]), { checks, session } = t.workspace;
    await checks.run('all');
    const [item] = checks.store.get().found;
    checks.accept(item, item.candidates[0], true);
    expect(session.getState().selection.ids).toEqual([t.first]);
    expect(feedback).toEqual([]);
    session.startGrip({ id: t.first, kind: 'vertex', index: 1 });
    t.click([50, 0.8]);
    expect(feedback).toMatchObject([{ decision: 'adjusted' }]);
  });

  it('refuse a correction when the line changed after it was found', async () => {
    const t = testWorkspace();
    engine([condition('c1', [candidate(t.first, [[0, 0], [50, 0.5], [100, 0]])])]);
    const { checks, session } = t.workspace;
    await checks.run('all');
    const [item] = checks.store.get().found;
    session.startGrip({ id: t.first, kind: 'vertex', index: 2 });
    t.click([103, 0]);
    expect(checks.outdated(item)).toBe(true);
    const before = t.state();
    expect(checks.accept(item, item.candidates[0])).toBe(false);
    expect(t.state()).toBe(before);
    t.type('U');
    expect(checks.outdated(item)).toBe(false);
  });

  it('do not let a suggestion through that breaks a rule', async () => {
    const t = testWorkspace();
    engine([condition('c1', [candidate(t.first, [[0, 0], [50, 40], [100, 0]])])]);
    const { checks } = t.workspace;
    await checks.run('all');
    const [item] = checks.store.get().found, before = t.state();
    expect(checks.plan(item, item.candidates[0])!.verdict.blocked).toBe(true);
    expect(checks.accept(item, item.candidates[0])).toBe(false);
    expect(t.state()).toBe(before);
  });

  it('accept many at once as one step, one correction for each line', async () => {
    const t = testWorkspace();
    engine([condition('a', [candidate(t.first, [[0, 0], [50, 0.5], [100, 0]])]), condition('b', [candidate(t.first, [[0, 0], [50, 0.2], [100, 0]])]), condition('c', [candidate(t.second, [[0, 10], [50, 10.4], [100, 10]])])]);
    const { checks } = t.workspace;
    await checks.run('all');
    expect(checks.acceptMany(checks.store.get().found)).toBe(2);
    expect(t.state().past).toHaveLength(1);
    expect(t.metres(t.first)[1]).toEqual([50, 0.5]);
    expect(t.metres(t.second)[1]).toEqual([50, 10.4]);
    expect(checks.open().map(item => item.id)).toEqual(['b']);
  });
});

describe('modes', () => {
  it('look around an edit again in Assist mode, but not in Manual mode', async () => {
    for (const [mode, requests] of [['assist', 1], ['manual', 0]] as const) {
      const t = testWorkspace({ mode }), { asked } = engine([]);
      t.type('L'); t.click([0, 50], [30, 50]); t.type('');
      await vi.advanceTimersByTimeAsync(2000);
      expect(asked).toHaveLength(requests);
      if (requests) expect(asked[0].area).toHaveLength(4);
    }
  });

  it('correct only the ticked and safe kinds automatically, over several rounds, as one step', async () => {
    const t = testWorkspace({ mode: 'automatic' });
    const first = condition('a', [candidate(t.first, [[0, 0], [50, 0.3], [100, 0]])], { automatic: true }), second = condition('b', [candidate(t.first, [[0, 0], [50, 0.5], [100, 0]])], { automatic: true });
    const unsafe = condition('c', [candidate(t.second, [[0, 10], [50, 10.4], [100, 10]])]);
    const { asked, feedback } = engine([first, unsafe], [second], []);
    expect(await t.workspace.checks.automatic(['duplicate_vertices', 'width_deviation'])).toBe(2);
    expect(asked.map(request => request.types)).toEqual([['duplicate_vertices'], ['duplicate_vertices'], ['duplicate_vertices']]);
    expect(t.state().past).toHaveLength(1);
    expect(t.metres(t.first)[1]).toEqual([50, 0.5]);
    expect(t.metres(t.second)[1]).toEqual([50, 10]);
    expect(feedback.map(item => item.note)).toEqual(['Applied by Controlled Automatic.', 'Applied by Controlled Automatic.']);
    t.type('U');
    expect(t.metres(t.first)[1]).toEqual([50, 0]);
  });

  it('correct nothing automatically when nothing is ticked, a layer is locked or the drawing moved on', async () => {
    const t = testWorkspace({ mode: 'automatic', locked: ['road_left_edges'] }), before = t.state();
    engine([condition('a', [candidate(t.first, [[0, 0], [50, 0.3], [100, 0]])], { automatic: true })]);
    expect(await t.workspace.checks.automatic([])).toBe(0);
    expect(await t.workspace.checks.automatic(['duplicate_vertices'])).toBe(0);
    expect(t.state()).toBe(before);
    t.workspace.toggleLock('road_left_edges');
    const running = t.workspace.checks.automatic(['duplicate_vertices']);
    t.type('DAL'); t.click([0, 100], [30, 100], [10, 105]);
    expect(await running).toBe(0);
    expect(t.last()).toContain('The drawing changed while it was being checked');
    expect(t.metres(t.first)[1]).toEqual([50, 0]);
  });
});
