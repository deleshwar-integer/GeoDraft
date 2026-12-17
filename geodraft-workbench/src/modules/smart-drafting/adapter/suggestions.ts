import type { Candidate, Condition } from '../api/drafting-api';
import type { Drawing } from '../core/drawing';
import type { Change, EditPlan } from '../core/rules/plan';
import { continuePath } from '../core/stored';

/** Trimming, extending and rounding move line ends on purpose. The engine checks those against their own limits. */
const END_STRATEGIES: readonly string[] = ['trim', 'extend', 'fillet'];

export const chosenCandidate = ({ candidates }: Condition) => candidates.find(item => item.chosen) ?? null;

/** Lines a correction would change. */
export const touchedLines = (candidate: Candidate) => candidate.changes.map(change => change.line_id);

/** A correction from the engine as an edit that the normal rules check again. Null when a line is gone. */
export function suggestionPlan(condition: Condition, candidate: Candidate, drawing: Drawing): EditPlan | null {
  if (!candidate.valid || !candidate.changes.length) return null;
  const changes: Change[] = [];
  for (const change of candidate.changes) {
    const entity = drawing.get(change.line_id);
    if (!entity) return null;
    if ('remove' in change) changes.push({ type: 'remove', id: entity.id });
    else changes.push({ type: 'set', id: entity.id, path: continuePath(entity.path, change.points, change.arcs, drawing.frame) });
  }
  const { properties, layer } = drawing.get(candidate.changes[0].line_id)!;
  return {
    operation: candidate.strategy.toUpperCase(), label: `${candidate.title}, ${String(properties.name ?? properties.road ?? layer)}`, changes,
    params: candidate.parameters, correction: !END_STRATEGIES.includes(candidate.strategy), source: `${condition.title.toLowerCase()} check`,
  };
}

/** Several corrections as one edit. A line can only take one at a time, so later ones for the same line wait. */
export function combinePlans(items: readonly { plan: EditPlan; lines: readonly string[] }[], label: string): { plan: EditPlan; used: number[] } {
  const taken = new Set<string>(), used: number[] = [], changes: Change[] = [];
  items.forEach(({ plan, lines }, index) => {
    if (lines.some(id => taken.has(id))) return;
    lines.forEach(id => taken.add(id));
    used.push(index);
    changes.push(...plan.changes);
  });
  return { used, plan: { operation: 'CORRECTIONS', label: `${label}, ${used.length} ${used.length === 1 ? 'correction' : 'corrections'}`, changes, source: 'geometry checks' } };
}
