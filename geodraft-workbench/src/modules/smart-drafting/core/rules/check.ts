import { changesOutside } from '../../../../shared/lib/area';
import { lockedNodes, OUTLINE_LAYERS, type Drawing } from '../drawing';
import { elementLength, tangentAt } from '../geometry/element';
import { flatten, pathNodes, selfCrossings, type Path } from '../geometry/path';
import { dist, dot, type Vec } from '../geometry/vec';
import { TANGENT_TOLERANCE } from '../ops/fillet';
import type { VerifiedWidth } from '../ops/roads';
import { joinedEnds, measureImpact, missingNodes, samePlace, type Impact } from './impact';
import { changedLines, type EditPlan } from './plan';

/** Every rule, with how it behaves unless the engineer changes it. `fixed` rules cannot be turned off. */
export const RULES = {
  'locked-layer': { name: 'Locked layers', mode: 'block', fixed: true },
  'section': { name: 'Stay inside the locked section', mode: 'block', fixed: true },
  'locked-vertex': { name: 'Locked vertices', mode: 'block', fixed: true },
  'coordinates': { name: 'Valid coordinates', mode: 'block', fixed: true },
  'valid-radius': { name: 'Valid arc radius', mode: 'block', fixed: true },
  'closed-outline': { name: 'Outlines stay closed', mode: 'block', fixed: true },
  'outside-region': { name: 'No change outside the correction area', mode: 'block', fixed: true },
  'verified-width': { name: 'Verified road width', mode: 'block', fixed: false },
  'max-displacement': { name: 'Largest correction', mode: 'block', fixed: false },
  'self-crossing': { name: 'No self-crossing', mode: 'block', fixed: false },
  'min-segment': { name: 'Shortest segment', mode: 'block', fixed: false },
  'fixed-ends': { name: 'Line ends stay in place', mode: 'off', fixed: false },
  'joined-ends': { name: 'Joined ends stay joined', mode: 'warn', fixed: false },
  'boundary': { name: 'Stay inside the DA boundary', mode: 'warn', fixed: false },
  'tangent': { name: 'Smooth joins stay smooth', mode: 'warn', fixed: false },
  'perpendicular': { name: 'Square corners stay square', mode: 'warn', fixed: false },
  'parallel': { name: 'Parallel pieces stay parallel', mode: 'off', fixed: false },
} as const satisfies Record<string, { name: string; mode: RuleMode; fixed: boolean }>;

export type RuleMode = 'block' | 'warn' | 'off';
export type RuleId = keyof typeof RULES;

export interface RuleSettings {
  modes: Partial<Record<RuleId, RuleMode>>;
  /** A verified width may differ by this much before an edit counts as changing it. */
  widthToleranceM: number;
  maxDisplacementM: number;
  minSegmentM: number;
  minRadiusM: number;
}

export const DEFAULT_RULES: RuleSettings = { modes: {}, widthToleranceM: 0.03, maxDisplacementM: 1.524, minSegmentM: 0.02, minRadiusM: 0.3 };

/** An area for edits, in the work frame. */
export interface EditSection { name: string; area: Vec[][] }

export interface RuleContext {
  drawing: Drawing;
  settings: RuleSettings;
  lockedLayers: ReadonlySet<string>;
  verifiedWidths: readonly VerifiedWidth[];
  boundary?: Path | null;
  /** The section that edits have to stay in. */
  section?: EditSection | null;
  /** Writes a length in the drawing's unit. */
  length(metres: number): string;
}

export interface Problem { rule: RuleId; mode: 'block' | 'warn'; message: string; at?: Vec }
export interface Verdict { blocked: boolean; problems: Problem[]; impact: Impact }

export const ruleMode = (rule: RuleId, { modes }: RuleSettings): RuleMode => RULES[rule].fixed ? RULES[rule].mode : modes[rule] ?? RULES[rule].mode;

/** Nothing in a project is further than this from its centre. Coordinates beyond it mean a wrong CRS or a typing slip. */
const MAX_REACH_M = 100_000;
const SQUARE = Math.sin(0.5 * Math.PI / 180);
const LOOSE_TANGENT = Math.cos(Math.max(TANGENT_TOLERANCE * 10, 0.5 * Math.PI / 180));

function insideOutline(outline: readonly Vec[], [x, y]: Vec) {
  let inside = false;
  for (let i = 0, j = outline.length - 1; i < outline.length; j = i++) {
    const [ax, ay] = outline[i], [bx, by] = outline[j];
    if (ay > y !== by > y && x < (bx - ax) * (y - ay) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/** Cosine of the turn at each joint, keyed by where the joint is in the vertex list. */
function joints(path: Path) {
  const nodes = pathNodes(path);
  return path.els.flatMap((el, i) => {
    const next = path.els[i + 1] ?? (path.closed ? path.els[0] : undefined);
    return next ? [{ node: el.b, index: nodes.indexOf(el.b), cos: dot(tangentAt(el, 1), tangentAt(next, 0)), curved: el.kind === 'arc' || next.kind === 'arc' }] : [];
  });
}

/** Check a plan against every rule. A blocked plan must not be committed. */
export function checkPlan(plan: EditPlan, context: RuleContext): Verdict {
  const { drawing, settings, length } = context;
  const problems: Problem[] = [];
  const report = (rule: RuleId, message: string, at?: Vec) => {
    const mode = ruleMode(rule, settings);
    if (mode !== 'off' && !problems.some(other => other.rule === rule && other.message === message)) problems.push({ rule, mode, message, at });
  };
  const lines = changedLines(drawing, plan);
  const current = new Map(lines.flatMap(({ before, after }) => before ? [[before.id, after] as const] : []));
  const added = lines.flatMap(({ before, after }) => !before && after ? [after] : []);
  // A break moves part of a line to a new one, and a join moves all of it, so a locked vertex may live on elsewhere.
  const survivors = lines.flatMap(({ after }) => after ? pathNodes(after) : []);
  const outline = context.boundary ? flatten(context.boundary) : null;

  if (context.section) {
    const { name, area } = context.section;
    const edits = lines.map(({ before, after }) => {
      const old = before && flatten(before.path);
      return { before: old, after: after && before?.path === after ? old : after?.els.length ? flatten(after) : null };
    });
    if (changesOutside(area, edits)) report('section', `This reaches outside “${name}”. Edits are limited to that section. Unlock it to work outside.`);
  }

  for (const { before, after, layer } of lines) {
    if (context.lockedLayers.has(layer)) report('locked-layer', `The layer ${layer} is locked. Unlock it to change its lines.`);
    if (before) {
      const locked = lockedNodes(before), nodes = pathNodes(before.path);
      const lost = [...locked].filter(i => !survivors.some(n => samePlace(n, nodes[i])));
      if (lost.length) report('locked-vertex', `${lost.length} locked ${lost.length === 1 ? 'vertex' : 'vertices'} would change. Unlock with LOCKVERTEX first.`, nodes[lost[0]].p);
    }
    if (OUTLINE_LAYERS.includes(layer)) {
      if (after && !after.closed) report('closed-outline', 'A building or boundary outline must stay closed.', after.els[0]?.a.p);
      if (!after && layer === 'boundary') report('closed-outline', 'The DA boundary cannot be removed.');
    }
    if (!after) continue;
    if (!after.els.length) { report('coordinates', 'The line would have no length.'); continue; }
    const nodes = pathNodes(after);
    if (nodes.some(({ p }) => !p.every(v => Number.isFinite(v) && Math.abs(v) < MAX_REACH_M))) {
      report('coordinates', 'A position is outside the project area. Check the coordinates and their CRS.');
      continue;
    }
    if (before?.path === after) continue;
    const old = before ? new Set(before.path.els) : new Set();
    for (const el of after.els) {
      if (old.has(el)) continue;
      if (el.kind === 'arc' && !(el.r >= settings.minRadiusM && Number.isFinite(el.r))) {
        report('valid-radius', `An arc would have a radius of ${length(el.r)}. The smallest allowed is ${length(settings.minRadiusM)}.`, el.a.p);
      }
      if (elementLength(el) < settings.minSegmentM) report('min-segment', `A segment would be shorter than ${length(settings.minSegmentM)}.`, el.a.p);
    }
    const crossed = selfCrossings(after);
    if (crossed.length && (!before || selfCrossings(before.path).length < crossed.length)) report('self-crossing', 'The line would cross itself.', crossed[0]);
    if (!before) continue;

    const first = before.path.els[0].a, last = before.path.els[before.path.els.length - 1].b;
    if (!before.path.closed && (!nodes.some(n => samePlace(n, first)) || !nodes.some(n => samePlace(n, last)))) {
      report('fixed-ends', 'An end of the line would move.');
    }
    if (plan.region) {
      const { minX, minY, maxX, maxY } = plan.region;
      const strays = missingNodes(before.path, after).filter(({ p: [x, y] }) => x < minX || x > maxX || y < minY || y > maxY);
      if (strays.length) report('outside-region', `${strays.length} ${strays.length === 1 ? 'vertex' : 'vertices'} outside the correction area would change.`, strays[0].p);
    }
    const joinedNow = joinedEnds(drawing, after, before.id, current, added);
    const joinedWas = joinedEnds(drawing, before.path, before.id, new Map(), []);
    if (joinedNow.length < joinedWas.length) {
      report('joined-ends', 'An end that touches another line would come apart.', joinedWas.find(p => !joinedNow.some(q => dist(p, q) < 0.001)));
    }
    if (outline && layer !== 'boundary') {
      const out = missingNodes(after, before.path).find(({ p }) => !insideOutline(outline, p));
      if (out && pathNodes(before.path).every(({ p }) => insideOutline(outline, p))) report('boundary', 'The line would leave the DA boundary.', out.p);
    }
    checkAngles(before.path, after, report);
  }

  const impact = measureImpact(drawing, plan, context.verifiedWidths);
  for (const { road, kind, beforeM, afterM, verifiedM, at } of impact.widths) {
    if (verifiedM === null || Math.abs(afterM - beforeM) <= settings.widthToleranceM) continue;
    const off = Math.abs(afterM - verifiedM);
    if (off <= settings.widthToleranceM || off < Math.abs(beforeM - verifiedM)) continue;
    report('verified-width', `The ${kind} width of ${road} was measured as ${length(verifiedM)}. This edit would change it from ${length(beforeM)} to `
      + `${length(afterM)}. Use PAIRSHIFT to move both edges together.`, at);
  }
  if (plan.correction && impact.maxDisplacementM > settings.maxDisplacementM + 1e-6) {
    report('max-displacement', `This would move the line by ${length(impact.maxDisplacementM)}. The largest automatic correction allowed is ${length(settings.maxDisplacementM)}.`);
  }
  return { blocked: problems.some(problem => problem.mode === 'block'), problems, impact };
}

function checkAngles(before: Path, after: Path, report: (rule: RuleId, message: string, at?: Vec) => void) {
  const now = joints(after), sameCount = pathNodes(before).length === pathNodes(after).length;
  for (const joint of joints(before)) {
    const match = now.find(other => samePlace(other.node, joint.node)) ?? (sameCount ? now.find(other => other.index === joint.index) : undefined);
    if (!match) continue;
    if (joint.curved && joint.cos > LOOSE_TANGENT && match.cos < LOOSE_TANGENT) report('tangent', 'A curve would no longer run smoothly into the next piece.', match.node.p);
    if (Math.abs(joint.cos) < SQUARE && Math.abs(match.cos) >= SQUARE) report('perpendicular', 'A square corner would no longer be square.', match.node.p);
  }
  if (!sameCount) return;
  before.els.forEach((el, i) => before.els.slice(i + 1).forEach((other, k) => {
    const a = after.els[i], b = after.els[i + 1 + k];
    if (el.kind !== 'line' || other.kind !== 'line' || a?.kind !== 'line' || b?.kind !== 'line' || (a === el && b === other)) return;
    const limit = Math.cos(0.5 * Math.PI / 180);
    if (Math.abs(dot(tangentAt(el, 0), tangentAt(other, 0))) > limit && Math.abs(dot(tangentAt(a, 0), tangentAt(b, 0))) < limit) {
      report('parallel', 'Two parallel pieces would no longer be parallel.', a.a.p);
    }
  }));
}
