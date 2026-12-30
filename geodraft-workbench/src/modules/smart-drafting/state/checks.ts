import type { LngLat } from '../../../shared/types/geo';
import { chosenCandidate, combinePlans, suggestionPlan, touchedLines } from '../adapter/suggestions';
import { analyzeLines, sendFeedback, type AnalysisReply, type Candidate, type Condition, type Decision } from '../api/drafting-api';
import { DIMENSION_LAYER } from '../core/commands/inquire';
import { Drawing, unionBox, type SourceLine } from '../core/drawing';
import { lengthsInUnit, type DrawingUnit } from '../core/geo/units';
import type { Box } from '../core/geometry/element';
import { roadKey } from '../core/ops/roads';
import type { Verdict } from '../core/rules/check';
import type { Change, EditPlan } from '../core/rules/plan';
import { continuePath } from '../core/stored';
import { Store } from '../lib/store';
import type { DraftingWorkspace } from './workspace';

/** A condition with the line coordinates it was found on. It is out of date as soon as one of those lines changes. */
export interface Found extends Condition { basis: ReadonlyMap<string, readonly LngLat[]> }
export type Scope = 'view' | 'all' | { ids: readonly string[] };

export interface ChecksState {
  running: boolean;
  problem: string | null;
  found: readonly Found[];
  /** When the last analysis finished, or null before the first one. */
  checkedAt: Date | null;
  scope: string;
  decided: ReadonlyMap<string, Decision>;
  focus: { id: string; candidate: number } | null;
}

const EMPTY: ChecksState = { running: false, problem: null, found: [], checkedAt: null, scope: '', decided: new Map(), focus: null };
/** Neighbours this close are sent along, so joins and corners next to the area are judged correctly. */
const CONTEXT_M = 60;
/** After an edit, problems this close to it are looked for again. */
const RECHECK_M = 15;
const RECHECK_DELAY_MS = 700;
const MAX_ROUNDS = 5;

const grown = ({ minX, minY, maxX, maxY }: Box, by: number): Box => ({ minX: minX - by, minY: minY - by, maxX: maxX + by, maxY: maxY + by });
/** The texts of a finding with their lengths in the drawing's unit. The measured values themselves stay in metres. */
function inUnit(condition: Condition, unit: DrawingUnit): Condition {
  const text = (value: string) => lengthsInUnit(value, unit);
  return {
    ...condition, message: text(condition.message), explanation: { ...condition.explanation, reason: text(condition.explanation.reason) },
    candidates: condition.candidates.map(item => ({ ...item, reason: text(item.reason), violations: item.violations.map(text) })),
  };
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/** Geometry checks of the open drawing, and what the engineer decided about each suggested correction. */
export class Checks {
  readonly store = new Store<ChecksState>(EMPTY);
  private request: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private waiting: Box | null = null;
  /** A correction that was applied to be finished by hand. The next edit of the same line makes it "adjusted". */
  private adjusting: { condition: Found; candidate: Candidate; verdict: Verdict; operation?: string } | null = null;
  private applying = false;

  constructor(private readonly workspace: DraftingWorkspace, private readonly runId: () => string | null) {}

  reset() {
    this.request?.abort();
    clearTimeout(this.timer);
    this.waiting = null;
    this.adjusting = null;
    this.store.set(EMPTY);
  }

  // ---- Analysis ----------------------------------------------------------------------------------------------------

  /** The lines to send for an area: everything near it, and the whole of every road that passes through it. */
  private linesFor(area: Box | null): SourceLine[] {
    const drawing = this.workspace.drawing(), all = [...drawing.all()].filter(entity => entity.layer !== DIMENSION_LAYER);
    if (!area) return all.map(entity => entity.source);
    const near = new Set(drawing.entitiesIn(grown(area, CONTEXT_M))), roads = new Set([...near].map(roadKey).filter(Boolean));
    return all.filter(entity => near.has(entity) || roads.has(roadKey(entity))).map(entity => entity.source);
  }

  private async ask(lines: SourceLine[], area: Box | null, types?: string[]): Promise<AnalysisReply> {
    const { frame } = this.workspace.drawing(), { limits } = this.workspace.store.get().preferences;
    const corners = area && ([[area.minX, area.minY], [area.maxX, area.minY], [area.maxX, area.maxY], [area.minX, area.maxY]] as const).map(([x, y]) => frame.toLngLat([x, y]));
    this.request?.abort();
    this.request = new AbortController();
    const reply = await analyzeLines(this.runId()!, {
      revision: this.workspace.documentRevision, lines: lines.map(({ id, layer, points, properties }) => ({ id, layer, points, properties })), types,
      ...(Object.keys(limits).length > 0 && { settings: limits }),
      ...(corners && { area: [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))] }),
    }, this.request.signal);
    return { ...reply, conditions: reply.conditions.map(item => inUnit(item, this.workspace.unit())) };
  }

  private basisOf(condition: Condition, lines: ReadonlyMap<string, SourceLine>): Found {
    const ids = new Set([...condition.line_ids, ...condition.candidates.flatMap(touchedLines)]);
    return { ...condition, basis: new Map([...ids].flatMap(id => { const line = lines.get(id); return line ? [[id, line.points] as const] : []; })) };
  }

  /** Look for problems. Nothing in the drawing changes. */
  async run(scope: Scope) {
    const { workspace } = this, drawing = workspace.drawing(), ids = typeof scope === 'object' ? new Set(scope.ids) : null;
    if (!this.runId() || workspace.store.get().status !== 'ready') return;
    if (!workspace.allows('ANALYZE')) { workspace.session.say('ANALYZE is switched off by the administrator.', 'error'); return; }
    clearTimeout(this.timer);
    this.waiting = null;
    const box = scope === 'all' ? null : ids ? drawing.bounds(ids) : workspace.view?.area() ?? null, area = box && grown(box, ids ? 1 : 0);
    const lines = this.linesFor(area), name = scope === 'all' ? 'the whole drawing' : ids ? `${ids.size} selected ${ids.size === 1 ? 'line' : 'lines'}` : 'the visible area';
    this.store.set({ running: true, problem: null });
    try {
      const reply = await this.ask(lines, area), sent = new Map(lines.map(line => [line.id, line]));
      const found = reply.conditions.filter(item => !ids || !item.line_ids.length || item.line_ids.some(id => ids.has(id))).map(item => this.basisOf(item, sent));
      this.show(found, name);
      workspace.session.say(`${found.length} ${found.length === 1 ? 'finding' : 'findings'} in ${name}. Nothing was changed.`, 'result');
    } catch (error) {
      if (isAbort(error)) return;
      this.store.set({ running: false, problem: message(error) });
      workspace.session.say(`The analysis failed: ${message(error)}`, 'error');
    }
  }

  private show(found: readonly Found[], scope: string) {
    const { decided, focus } = this.store.get(), kept = new Map(decided);
    // A correction that was taken back with undo leaves its condition open again. A rejection stays.
    for (const { id } of found) if (kept.get(id) !== 'rejected') kept.delete(id);
    this.store.set({ running: false, problem: null, found, scope, checkedAt: new Date(), decided: kept, focus: focus && found.some(item => item.id === focus.id) ? focus : null });
  }

  /** The drawing changed. In Assist mode the surroundings are checked again after a short pause. */
  edited(ids: readonly string[], before: Box | null, plan?: EditPlan) {
    if (plan && !this.applying) this.noteAdjustment(ids, plan);
    if (!this.workspace.allows('ANALYZE')) return;
    const { mode } = this.workspace.store.get().preferences, after = this.workspace.drawing().bounds(ids);
    const boxes = [before, after, this.waiting].filter(box => box !== null);
    if (mode !== 'assist' || !boxes.length) return;
    this.waiting = unionBox(boxes);
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.recheck(), RECHECK_DELAY_MS);
  }

  private async recheck() {
    if (!this.waiting || !this.runId()) return;
    const area = grown(this.waiting, RECHECK_M), lines = this.linesFor(area), { scope, running } = this.store.get();
    // Wait for an analysis that is still running, because only one can be open at a time.
    if (running) { this.timer = setTimeout(() => void this.recheck(), RECHECK_DELAY_MS); return; }
    this.waiting = null;
    this.store.set({ running: true, problem: null });
    try {
      const reply = await this.ask(lines, area), sent = new Map(lines.map(line => [line.id, line])), { frame } = this.workspace.drawing();
      const fresh = reply.conditions.filter(item => item.at).map(item => this.basisOf(item, sent)), ids = new Set(fresh.map(item => item.id));
      const others = this.store.get().found.filter(item => {
        if (ids.has(item.id) || !item.at) return !ids.has(item.id);
        const [x, y] = frame.toLocal(item.at), inside = x >= area.minX && x <= area.maxX && y >= area.minY && y <= area.maxY;
        return !inside && !this.outdated(item);
      });
      this.show([...fresh, ...others], scope || 'the area you edited');
    } catch (error) {
      if (!isAbort(error)) this.store.set({ running: false, problem: message(error) });
    }
  }

  /** True when a line this finding is about has changed since it was found. */
  outdated(condition: Found) {
    const drawing = this.workspace.drawing();
    return [...condition.basis].some(([id, points]) => {
      const now = drawing.get(id)?.source.points;
      // Undo brings the same coordinates back in a new list.
      return now !== points && (now?.length !== points.length || now.some(([lng, lat], i) => lng !== points[i][0] || lat !== points[i][1]));
    });
  }

  /** Findings without a decision, on lines that are visible. */
  open(): Found[] {
    const { found, decided } = this.store.get(), { workspace } = this, drawing = workspace.drawing();
    return found.filter(({ id, line_ids: lines }) => !decided.has(id)
      && (!lines.length || lines.some(line => { const entity = drawing.get(line); return entity && workspace.layerVisible(entity.layer); })));
  }

  // ---- Suggestions -------------------------------------------------------------------------------------------------

  focus(id: string | null, candidate?: number) {
    const item = this.store.get().found.find(other => other.id === id);
    this.store.set({ focus: item ? { id: item.id, candidate: candidate ?? Math.max(0, item.candidates.findIndex(other => other.chosen)) } : null });
  }

  /** A suggestion as an edit, with what the rules say about it. Null when it cannot be applied. */
  plan(condition: Found, candidate: Candidate | null | undefined): { plan: EditPlan; verdict: Verdict } | null {
    if (!candidate || this.outdated(condition)) return null;
    const plan = suggestionPlan(condition, candidate, this.workspace.drawing());
    return plan && { plan, verdict: this.workspace.session.check(plan) };
  }

  private commit(plan: EditPlan): Verdict {
    this.applying = true;
    try { return this.workspace.session.commit(plan); } finally { this.applying = false; }
  }

  private decide(ids: readonly string[], decision: Decision) {
    this.store.set({ decided: new Map([...this.store.get().decided, ...ids.map(id => [id, decision] as const)]) });
  }

  accept(condition: Found, candidate: Candidate, adjust = false): boolean {
    const { session } = this.workspace, ready = this.plan(condition, candidate);
    if (!ready) { session.say('The line changed after this was found. Analyse it again.', 'error'); return false; }
    this.finishAdjusting();
    const verdict = this.commit(ready.plan);
    if (verdict.blocked) {
      verdict.problems.filter(problem => problem.mode === 'block').forEach(problem => session.say(problem.message, 'error'));
      return false;
    }
    const operation = this.workspace.lastOperation;
    session.say(`${ready.plan.label}. ${adjust ? 'Finish it with the grips. Undo takes it back.' : 'Undo takes it back.'}`, 'result');
    if (adjust) {
      this.adjusting = { condition, candidate, verdict, operation };
      session.select(touchedLines(candidate));
    } else this.record('accepted', condition, candidate, { verdict, operation });
    this.decide([condition.id], adjust ? 'adjusted' : 'accepted');
    this.store.set({ focus: null });
    return true;
  }

  reject(condition: Found, candidate: Candidate | null, note = '') {
    this.decide([condition.id], 'rejected');
    this.store.set({ focus: null });
    this.record('rejected', condition, candidate, { note });
    this.workspace.session.say(`Rejected: ${condition.title.toLowerCase()}. The line stays as it is.`);
  }

  /** Apply the chosen correction of several findings as one undo step. Findings that share a line wait for the next round. */
  acceptMany(conditions: readonly Found[]): number {
    const { session } = this.workspace;
    const ready = conditions.flatMap(condition => {
      const candidate = chosenCandidate(condition), result = this.plan(condition, candidate);
      return candidate && result && !result.verdict.blocked ? [{ condition, candidate, plan: result.plan, verdict: result.verdict, lines: touchedLines(candidate) }] : [];
    });
    if (!ready.length) { session.say('None of these corrections can be applied now.', 'error'); return 0; }
    this.finishAdjusting();
    const { plan, used } = combinePlans(ready, 'Approved corrections'), verdict = this.commit(plan);
    if (verdict.blocked) {
      session.say(`Together these corrections break a rule, so none was applied. ${verdict.problems.find(problem => problem.mode === 'block')!.message}`, 'error');
      return 0;
    }
    const operation = this.workspace.lastOperation, done = used.map(index => ready[index]);
    for (const item of done) this.record('accepted', item.condition, item.candidate, { verdict: item.verdict, operation, note: 'Accepted together with others.' });
    this.decide(done.map(item => item.condition.id), 'accepted');
    const left = conditions.length - done.length;
    session.say(`${plan.label}. ${left ? `${left} could not be applied in the same step.` : ''} Undo takes them back together.`, 'result');
    return done.length;
  }

  /**
   * Controlled Automatic. Corrects only the condition types the engineer switched on and the engine marks as safe. Later
   * rounds work on the corrected lines in memory. The result is stored as one undo step, and reported line by line.
   */
  async automatic(types: readonly string[]): Promise<number> {
    const { workspace } = this, { session } = workspace, safe = workspace.store.get().run?.automatic_conditions ?? [], wanted = types.filter(type => safe.includes(type));
    if (!wanted.length || !this.runId()) { session.say('Choose which problems may be corrected automatically first.', 'error'); return 0; }
    const start = workspace.drawing(), revision = workspace.documentRevision;
    const originals = new Map(this.linesFor(null).map(line => [line.id, line])), lines = new Map(originals), applied: { condition: Found; candidate: Candidate; verdict: Verdict }[] = [];
    this.store.set({ running: true, problem: null });
    try {
      for (let round = 0; round < MAX_ROUNDS; round++) {
        const drawing = round ? new Drawing(start.frame, lines.values()) : start, taken = new Set<string>();
        const reply = await this.ask([...lines.values()], null, wanted);
        let changed = false;
        for (const item of reply.conditions) {
          const candidate = chosenCandidate(item), ids = candidate ? touchedLines(candidate) : [];
          const editable = ids.every(id => { const entity = drawing.get(id); return entity && session.editable(entity) && !taken.has(id); });
          if (!item.automatic || !candidate || !ids.length || !editable) continue;
          const condition = this.basisOf(item, lines), plan = suggestionPlan(condition, candidate, drawing), verdict = plan && session.check(plan, drawing);
          if (!verdict || verdict.blocked) continue;
          ids.forEach(id => taken.add(id));
          for (const change of candidate.changes) {
            const line = lines.get(change.line_id)!;
            if ('remove' in change) lines.delete(line.id);
            else lines.set(line.id, { ...line, points: change.points, properties: { ...line.properties, corner_fit_arcs: change.arcs ?? undefined } });
          }
          applied.push({ condition, candidate, verdict });
          changed = true;
        }
        if (!changed) break;
      }
      this.store.set({ running: false });
      if (workspace.documentRevision !== revision) { session.say('The drawing changed while it was being checked, so nothing was corrected. Run it again.', 'error'); return 0; }
      if (!applied.length) { session.say('Nothing to correct automatically.', 'result'); return 0; }
      const changes = [...originals.values()].flatMap((line): Change[] => {
        const next = lines.get(line.id), entity = start.get(line.id);
        if (!entity || next === line) return [];
        return next ? [{ type: 'set', id: line.id, path: continuePath(entity.path, next.points, next.properties.corner_fit_arcs, start.frame) }] : [{ type: 'remove', id: line.id }];
      });
      const plan: EditPlan = { operation: 'AUTOMATIC', label: `Automatic corrections, ${applied.length}`, changes, correction: true, source: 'controlled automatic mode' };
      this.finishAdjusting();
      const verdict = this.commit(plan);
      if (verdict.blocked) { session.say(`Nothing was corrected, because the result breaks a rule. ${verdict.problems.find(problem => problem.mode === 'block')!.message}`, 'error'); return 0; }
      const operation = workspace.lastOperation;
      for (const item of applied) {
        session.say(`Corrected: ${item.condition.message}`);
        this.record('accepted', item.condition, item.candidate, { verdict: item.verdict, operation, note: 'Applied by Controlled Automatic.' });
      }
      session.say(`${plan.label}. Undo takes them back together.`, 'result');
      return applied.length;
    } catch (error) {
      if (isAbort(error)) return 0;
      this.store.set({ running: false, problem: message(error) });
      session.say(`Nothing was corrected: ${message(error)}`, 'error');
      return 0;
    }
  }

  // ---- The record of decisions -------------------------------------------------------------------------------------

  private noteAdjustment(ids: readonly string[], plan: EditPlan) {
    const { adjusting } = this;
    if (!adjusting) return;
    if (!touchedLines(adjusting.candidate).some(id => ids.includes(id))) { this.finishAdjusting(); return; }
    this.adjusting = null;
    this.record('adjusted', adjusting.condition, adjusting.candidate, { ...adjusting, note: `Changed afterwards: ${plan.label}` });
  }

  /** Close an applied correction that was not changed afterwards. */
  finishAdjusting() {
    const { adjusting } = this;
    this.adjusting = null;
    if (adjusting) this.record('accepted', adjusting.condition, adjusting.candidate, adjusting);
  }

  /** Decisions feed reports only. A record that cannot be stored never takes an edit back. */
  private record(decision: Decision, condition: Found, candidate: Candidate | null, { verdict, operation, note }: { verdict?: Verdict; operation?: string; note?: string }) {
    const runId = this.runId(), source = this.workspace.store.get().run?.sources.find(item => item.name === condition.measurements.source);
    if (!runId) return;
    sendFeedback(runId, {
      decision, condition: condition.type, strategy: candidate?.strategy ?? condition.strategy, condition_id: condition.id, operation, note: note || undefined,
      evidence: candidate?.evidence ?? condition.evidence, line_ids: candidate ? touchedLines(candidate) : condition.line_ids,
      parameters: candidate?.parameters ?? {}, metrics: candidate?.metrics ?? {}, measurements: condition.measurements,
      validation: verdict ? { blocked: verdict.blocked, problems: verdict.problems.map(({ rule, mode, message: text }) => ({ rule, mode, message: text })) } : {},
      ...(source && { source_quality: { ...source.quality } }),
    }).catch((error: unknown) => this.workspace.session.say(`The decision could not be recorded: ${message(error)}`, 'error'));
  }
}
