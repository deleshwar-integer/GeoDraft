import { lockedNodes, type Drawing, type Entity, type Pick } from '../drawing';
import type { WorkFrame } from '../geo/work-frame';
import type { Box, Node } from '../geometry/element';
import { pathNodes, type Path } from '../geometry/path';
import type { Vec } from '../geometry/vec';
import type { Falloff } from '../ops/vertices';
import type { VerifiedWidth } from '../ops/roads';
import type { Verdict } from '../rules/check';
import { changedLines, type EditPlan, type Properties } from '../rules/plan';
import { missingNodes } from '../rules/impact';

/** A choice typed at a prompt. The capital letters of the name are its short form, as in eXit. */
export interface Option { key: string; name: string }
export const option = (name: string): Option => ({ key: name.replace(/[^A-Z0-9]/g, ''), name });

export type PreviewStyle = 'new' | 'old' | 'guide' | 'highlight';
export interface Preview {
  paths?: { path: Path; style: PreviewStyle }[];
  labels?: { p: Vec; text: string }[];
  marks?: { p: Vec; kind: 'moved' | 'locked' | 'problem' | 'picked' }[];
}

export interface Cursor {
  /** The position after snapping, ortho, polar and grid. */
  at: Node;
  /** The line under the cursor, when the prompt asks for one. */
  pick: Pick | null;
  pixel: number;
}

/**
 * What a command is waiting for. `state` names the step, so a command is a state machine whose states can be listed,
 * shown and tested. The same inputs always lead through the same states.
 */
export interface Prompt {
  state: string;
  text: string;
  accepts: readonly ('point' | 'number' | 'object' | 'objects')[];
  /** How a typed number is read. Lengths arrive in metres, angles in radians. */
  quantity?: 'length' | 'angle' | 'number';
  options?: readonly Option[];
  /** Shown in angle brackets and used when Enter is pressed. */
  fallback?: string;
  /** Where relative input, ortho, perpendicular and tangent snaps start from. */
  base?: Vec;
  /** Lines this prompt lets the user pick. */
  accept?(entity: Entity): boolean;
  /** The prompt is for vertices: a click takes the nearest one, and a window works in both directions. */
  vertices?: boolean;
  /** Pressing Enter or clicking anywhere accepts the plan being shown. */
  plan?: EditPlan;
  preview?(cursor: Cursor | null): Preview | null;
}

export type Input =
  | { kind: 'point'; at: Node }
  | { kind: 'number'; value: number }
  | { kind: 'object'; pick: Pick }
  | { kind: 'objects'; ids: string[]; remove: boolean; box?: Box; crossing?: boolean }
  | { kind: 'option'; key: string }
  | { kind: 'enter' };

export type Run<T = void> = Generator<Prompt, T, Input>;

/** Values that commands remember from one use to the next. Lengths are in metres. */
export interface CommandMemory {
  filletRadius: number;
  filletTrim: boolean;
  chamfer: [number, number];
  offset: number;
  joinGap: number;
  influence: number;
  falloff: Falloff;
  maxVertices: number | null;
  taper: number;
  curveTolerance: number;
  simplifyTolerance: number;
}

export const DEFAULT_MEMORY: CommandMemory = {
  filletRadius: 3.048, filletTrim: true, chamfer: [1.524, 1.524], offset: 3.048, joinGap: 0, influence: 15.24, falloff: 'smooth',
  maxVertices: null, taper: 6.096, curveTolerance: 0.1524, simplifyTolerance: 0.0152,
};

export type ZoomTarget = Box | 'in' | 'out' | 'previous';

/** Everything a command may use. Commands never touch the map, the page or the stored document directly. */
export interface CommandContext {
  readonly drawing: Drawing;
  readonly references: Drawing | null;
  readonly frame: WorkFrame;
  readonly memory: CommandMemory;
  remember(values: Partial<CommandMemory>): void;
  /** Layer that new lines go to. */
  readonly layer: string;
  readonly selection: readonly string[];
  /** Selected vertices per line. */
  readonly vertices: ReadonlyMap<string, ReadonlySet<number>>;
  select(ids: readonly string[], vertices?: ReadonlyMap<string, ReadonlySet<number>>): void;
  readonly verifiedWidths: readonly VerifiedWidth[];
  /** Ask before a change is made. When off, the click that completes the command is the confirmation. */
  readonly confirmEdits: boolean;
  /** Largest distance on the ground over which a vertex may be snapped as a correction. */
  readonly snapCorrectionM: number;
  say(text: string, tone?: 'info' | 'error' | 'result'): void;
  visible(entity: Entity): boolean;
  /** Visible, on an unlocked layer, and not left out by the selection filter. */
  editable(entity: Entity): boolean;
  check(plan: EditPlan): Verdict;
  /** Check the plan and commit it as one undo step. Returns the verdict. A blocked plan changes nothing. */
  commit(plan: EditPlan): Verdict;
  length(metres: number): string;
  area(squareMetres: number): string;
  /** A position in the drawing's coordinates, or in longitude and latitude when there are none. */
  position(p: Vec): string;
  host: {
    undo(): string | null;
    redo(): string | null;
    save(): boolean;
    openDrawings(): boolean;
    saveAs(): boolean;
    makeCheckpoint(): boolean;
    showSections(): boolean;
    writeNote(): boolean;
    showReferences(): boolean;
    zoom(target: ZoomTarget): void;
    regenerate(): void;
    /** Open or close the list of layers. Returns whether it is open now. */
    toggleLayers(): boolean;
    analyze(ids: readonly string[]): void;
  };
}

/** Properties of a line drawn here. Identity such as a road id stays with the original line. */
export const drafted = (operation: string, from?: Entity): Properties => ({
  source: 'smart_drafting', operation, ...(from ? { copied_from: from.id } : {}),
});

/** The lines before and after a plan, and the vertices it changes. */
export function previewPlan(drawing: Drawing, plan: EditPlan): Preview {
  const preview = { paths: [] as NonNullable<Preview['paths']>, marks: [] as NonNullable<Preview['marks']>, labels: [] };
  for (const { before, after } of changedLines(drawing, plan)) {
    if (before && after !== before.path) preview.paths.push({ path: before.path, style: 'old' });
    if (after && after !== before?.path) preview.paths.push({ path: after, style: 'new' });
    if (!before || !after || after === before.path) continue;
    preview.marks.push(...missingNodes(after, before.path).map(({ p }) => ({ p, kind: 'moved' as const })));
    const nodes = pathNodes(before.path);
    preview.marks.push(...[...lockedNodes(before)].map(i => ({ p: nodes[i].p, kind: 'locked' as const })));
  }
  return preview;
}

/** One line that says what a plan does, for example "2 lines, 5 vertices, moved up to 2.00 ft". */
export function describeImpact(ctx: { length: CommandContext['length'] }, { impact, problems }: Verdict): string {
  const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  const parts = [impact.linesChanged && count(impact.linesChanged, 'line') + ' changed', impact.linesAdded && count(impact.linesAdded, 'line') + ' added',
    impact.linesRemoved && count(impact.linesRemoved, 'line') + ' removed', impact.verticesChanged && count(impact.verticesChanged, 'vertex', 'vertices'),
    impact.maxDisplacementM > 0.0005 && `moved up to ${ctx.length(impact.maxDisplacementM)}`];
  const widths = impact.widths.map(({ road, kind, beforeM, afterM }) => `${road} ${kind === 'modeled' ? '' : `${kind} `}width ${ctx.length(beforeM)} to ${ctx.length(afterM)}`);
  return [parts.filter(Boolean).join(', '), ...widths, ...problems.map(problem => problem.message)].filter(Boolean).join('. ');
}

/** Show a finished plan, let the user accept it, and commit it. Returns false when it was refused or declined. */
export function* propose(ctx: CommandContext, plan: EditPlan, note = ''): Run<boolean> {
  const verdict = ctx.check(plan);
  if (verdict.blocked) {
    for (const problem of verdict.problems) if (problem.mode === 'block') ctx.say(problem.message, 'error');
    return false;
  }
  if (ctx.confirmEdits) {
    const input = yield {
      state: 'confirm', text: [`Apply: ${plan.label}?`, note, describeImpact(ctx, verdict)].filter(Boolean).join(' '), accepts: ['point'],
      options: [option('Yes'), option('No')], fallback: 'Yes', plan, preview: () => previewPlan(ctx.drawing, plan),
    };
    if (input.kind === 'option' && input.key === 'N') {
      ctx.say('Not applied. Nothing changed.');
      return false;
    }
  }
  return apply(ctx, plan);
}

/** Commit a plan and report what happened. */
export function apply(ctx: CommandContext, plan: EditPlan): boolean {
  const verdict = ctx.commit(plan);
  for (const problem of verdict.problems) if (problem.mode === 'block' || !verdict.blocked) ctx.say(problem.message, problem.mode === 'block' ? 'error' : 'info');
  if (!verdict.blocked) ctx.say(plan.label, 'result');
  return !verdict.blocked;
}

/** Ask for lines until Enter. Lines selected before the command started are used straight away. */
export function* askObjects(ctx: CommandContext, text = 'Select objects', accept: (entity: Entity) => boolean = e => ctx.editable(e)): Run<Entity[]> {
  const entities = (ids: Iterable<string>) => [...ids].flatMap(id => ctx.drawing.get(id) ?? []).filter(accept);
  const ready = entities(ctx.selection);
  if (ready.length) return ready;
  const chosen = new Set<string>();
  for (;;) {
    const input = yield {
      state: 'select-objects', text: chosen.size ? `${text} (${chosen.size} selected)` : text, accepts: ['objects'], accept,
      preview: () => ({ paths: entities(chosen).map(({ path }) => ({ path, style: 'highlight' })) }),
    };
    if (input.kind === 'enter') return entities(chosen);
    if (input.kind !== 'objects') continue;
    for (const { id } of entities(input.ids)) if (input.remove) chosen.delete(id); else chosen.add(id);
  }
}

/** Ask for one line. Null when the user pressed Enter. */
export function* askObject(ctx: CommandContext, prompt: Omit<Prompt, 'accepts'>): Run<Pick | Extract<Input, { kind: 'option' }> | null> {
  for (;;) {
    const input = yield { accept: entity => ctx.editable(entity), ...prompt, accepts: ['object'] };
    if (input.kind === 'object') return input.pick;
    if (input.kind === 'option') return input;
    if (input.kind === 'enter') return null;
  }
}

/** Ask for a length. Two clicked points also give one. */
export function* askLength(ctx: CommandContext, state: string, text: string, current: number): Run<number> {
  let from = null as Node | null;
  for (;;) {
    const input: Input = yield {
      state, text: from ? 'Specify second point' : text, accepts: ['number', 'point'], quantity: 'length', fallback: ctx.length(current), base: from?.p,
    };
    if (input.kind === 'enter') return current;
    if (input.kind === 'number') {
      if (input.value >= 0) return input.value;
      ctx.say('The value must be zero or more.', 'error');
    }
    if (input.kind === 'point') {
      if (from) return Math.hypot(input.at.p[0] - from.p[0], input.at.p[1] - from.p[1]);
      from = input.at;
    }
  }
}
