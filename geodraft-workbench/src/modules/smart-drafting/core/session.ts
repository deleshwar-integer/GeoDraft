import { nearestGridPoint } from './geo/grid';
import { around, nearestNode, type Drawing, type Entity, type Pick } from './drawing';
import type { DrawingFrame } from './geo/drawing-frame';
import { formatArea, formatLength, type DrawingUnit } from './geo/units';
import { boxesTouch, crossings, elementBox, line, node, pointAt, SAME_POINT_M, type Box, type Node } from './geometry/element';
import { pathNodes, type Path } from './geometry/path';
import { add, dist, mul, sub, unit as unitVector, type Vec } from './geometry/vec';
import { parseInput } from './commands/input';
import { gripEdit, type GripTarget } from './commands/correct';
import {
  DEFAULT_MEMORY, previewPlan, type CommandContext, type CommandMemory, type Input, type Preview, type Prompt, type Run, type ZoomTarget,
} from './commands/prompt';
import type { CommandDefinition, CommandRegistry } from './commands/registry';
import type { VerifiedWidth } from './ops/roads';
import { checkPlan, DEFAULT_RULES, type EditSection, type RuleSettings, type Verdict } from './rules/check';
import type { EditPlan } from './rules/plan';
import { acquire, aidCursor, DEFAULT_MODES, snapTo, type Acquired, type Snap, type SnapMode, type SnapPoint } from './snap/snap';

export interface DraftingSettings {
  snap: boolean;
  modes: readonly SnapMode[];
  aperturePx: number;
  /** When off, only lines on the current layer attract the cursor. */
  crossLayer: boolean;
  /** Longest distance on the ground a vertex may be moved by a snap correction. It never depends on the zoom. */
  snapCorrectionM: number;
  tracking: boolean;
  ortho: boolean;
  polar: boolean;
  polarStepDeg: number;
  grid: boolean;
  gridSnap: boolean;
  gridSpacingM: number;
  dynamicInput: boolean;
  confirmEdits: boolean;
  /** Clicking adds to the selection. When off, a click replaces it and Shift adds. */
  pickAdd: boolean;
  /** Layers the engineer may select. Empty means every layer. */
  selectable: readonly string[];
  rules: RuleSettings;
}

export const DEFAULT_SETTINGS: DraftingSettings = {
  snap: true, modes: DEFAULT_MODES, aperturePx: 12, crossLayer: true, snapCorrectionM: 0.6096, tracking: true, ortho: false, polar: false, polarStepDeg: 45,
  grid: false, gridSnap: false, gridSpacingM: 3.048, dynamicInput: true, confirmEdits: true, pickAdd: true, selectable: [], rules: DEFAULT_RULES,
};

/** What the drafting session needs from the application around it. */
export interface SessionHost {
  drawing(): Drawing;
  references(): Drawing | null;
  drawingFrame(): DrawingFrame | null;
  unit(): DrawingUnit;
  snapPoints(): readonly SnapPoint[];
  verifiedWidths(): readonly VerifiedWidth[];
  boundary(): Path | null;
  /** The section that edits have to stay in, or null for none. */
  section(): EditSection | null;
  layer(): string;
  layerVisible(layer: string): boolean;
  layerLocked(layer: string): boolean;
  /** Store a checked plan as one undo step. Returns the ids of the lines it added, in order. */
  commit(plan: EditPlan, verdict: Verdict): string[];
  undo(): string | null;
  redo(): string | null;
  save(): boolean;
  /** Show the list of drawings, or ask for the name of a copy or a checkpoint. All return false when that is not possible. */
  openDrawings(): boolean;
  saveAs(): boolean;
  makeCheckpoint(): boolean;
  /** Show the sections. Returns false when the drawing cannot have any. */
  showSections(): boolean;
  /** Write a note, or show the notes to someone who cannot add one. Returns false when there are none on this server. */
  writeNote(): boolean;
  showReferences(): boolean;
  zoom(target: ZoomTarget): void;
  regenerate(): void;
  /** Open or close the list of layers. Returns whether it is open now. */
  toggleLayers(): boolean;
  analyze(ids: readonly string[]): void;
}

export interface HistoryLine { id: number; tone: 'command' | 'prompt' | 'info' | 'error' | 'result'; text: string }

export interface Selection {
  ids: readonly string[];
  vertices: ReadonlyMap<string, ReadonlySet<number>>;
}

/** What the user interface shows. A new object every time something other than the cursor changes. */
export interface SessionState {
  command: string | null;
  prompt: Prompt | null;
  history: readonly HistoryLine[];
  selection: Selection;
  /** First corner of a selection window that is being drawn. */
  window: Vec | null;
  /** A snap mode chosen for the next point only. */
  override: SnapMode | 'M2P' | 'NONE' | null;
  memory: CommandMemory;
}

/** Where the pointer is, after every aid. Changes with every mouse move, so it is kept apart from the rest. */
export interface CursorState {
  raw: Vec;
  at: Node;
  snap: Snap | null;
  /** Set when ortho or polar fixed the direction, in radians. */
  angle: number | null;
  pick: Pick | null;
  pixel: number;
  grip: GripTarget | null;
  /** Points that alignment paths start from. */
  acquired: readonly Acquired[];
}

const NO_SELECTION: Selection = { ids: [], vertices: new Map() };
const HISTORY_LIMIT = 500;
const PICK_PX = 8;
const GRIP_PX = 8;
const MAX_ACQUIRED = 4;

/**
 * One drafting session: the selection, the running command and the snaps. It is plain code without a map or a page, so
 * the same inputs always give the same result and every command can be tested.
 */
export class DraftingSession {
  state: SessionState = { command: null, prompt: null, history: [], selection: NO_SELECTION, window: null, override: null, memory: DEFAULT_MEMORY };
  cursor: CursorState | null = null;
  settings = DEFAULT_SETTINGS;
  private readonly listeners = new Set<() => void>();
  private readonly cursorListeners = new Set<() => void>();
  private run: Run | null = null;
  private paused: { command: string | null; run: Run; prompt: Prompt }[] = [];
  private lastCommand: CommandDefinition | null = null;
  private lastPoint: Node | null = null;
  private lastSelection: Selection = NO_SELECTION;
  private acquired: Acquired[] = [];
  private midpoint: Vec | null = null;
  private lineNumber = 0;
  private readonly context: CommandContext;

  constructor(private readonly host: SessionHost, private registry: CommandRegistry, memory: Partial<CommandMemory> = {}) {
    this.state = { ...this.state, memory: { ...DEFAULT_MEMORY, ...memory } };
    this.context = this.createContext();
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  subscribeCursor = (listener: () => void) => { this.cursorListeners.add(listener); return () => { this.cursorListeners.delete(listener); }; };
  getState = () => this.state;
  getCursor = () => this.cursor;

  private change(values: Partial<SessionState>) {
    this.state = { ...this.state, ...values };
    this.listeners.forEach(listener => listener());
  }

  private moveCursor(cursor: CursorState | null) {
    this.cursor = cursor;
    this.cursorListeners.forEach(listener => listener());
  }

  useRegistry(registry: CommandRegistry) { this.registry = registry; }

  configure(values: Partial<DraftingSettings>) {
    this.settings = { ...this.settings, ...values };
    if (values.tracking === false) this.acquired = [];
    this.change({});
    if (this.cursor) this.hover(this.cursor.raw, this.cursor.pixel);
  }

  say(text: string, tone: HistoryLine['tone'] = 'info') {
    this.change({ history: [...this.state.history, { id: ++this.lineNumber, tone, text }].slice(-HISTORY_LIMIT) });
  }

  // ---- What commands may do ------------------------------------------------------------------------------------

  private createContext(): CommandContext {
    const session = this, { host } = this;
    return {
      get drawing() { return host.drawing(); },
      get references() { return host.references(); },
      get frame() { return host.drawing().frame; },
      get memory() { return session.state.memory; },
      remember: values => session.change({ memory: { ...session.state.memory, ...values } }),
      get layer() { return host.layer(); },
      get selection() { return session.state.selection.ids; },
      get vertices() { return session.state.selection.vertices; },
      select: (ids, vertices) => session.select(ids, vertices),
      get verifiedWidths() { return host.verifiedWidths(); },
      get confirmEdits() { return session.settings.confirmEdits; },
      get snapCorrectionM() { return session.settings.snapCorrectionM; },
      say: (text, tone) => session.say(text, tone),
      visible: entity => host.layerVisible(entity.layer),
      editable: entity => session.editable(entity),
      check: plan => session.check(plan),
      commit: plan => session.commit(plan),
      length: metres => formatLength(metres, host.unit()),
      area: squareMetres => formatArea(squareMetres, host.unit()),
      position: p => session.describePosition(p),
      host: {
        undo: () => session.step('undo'), redo: () => session.step('redo'), save: () => host.save(), openDrawings: () => host.openDrawings(), saveAs: () => host.saveAs(), makeCheckpoint: () => host.makeCheckpoint(), showSections: () => host.showSections(), writeNote: () => host.writeNote(), showReferences: () => host.showReferences(), zoom: target => host.zoom(target),
        regenerate: () => host.regenerate(), toggleLayers: () => host.toggleLayers(), analyze: ids => host.analyze(ids),
      },
    };
  }

  editable(entity: Entity) {
    const { selectable } = this.settings;
    return this.host.layerVisible(entity.layer) && !this.host.layerLocked(entity.layer) && (!selectable.length || selectable.includes(entity.layer));
  }

  /** Test a plan against the rules, on the current drawing unless another one is given. Nothing is stored. */
  check(plan: EditPlan, drawing = this.host.drawing()): Verdict {
    const { host } = this;
    const layers = new Set(plan.changes.map(change => change.type === 'add' ? change.layer : drawing.get(change.id)?.layer ?? ''));
    return checkPlan(plan, {
      drawing, settings: this.settings.rules, lockedLayers: new Set([...layers].filter(layer => host.layerLocked(layer))),
      verifiedWidths: host.verifiedWidths(), boundary: host.boundary(), section: host.section(), length: metres => formatLength(metres, host.unit()),
    });
  }

  /** Check a plan and store it. A blocked plan changes nothing. */
  commit(plan: EditPlan): Verdict {
    const verdict = this.check(plan);
    if (verdict.blocked || !plan.changes.length) return verdict;
    this.host.commit(plan, verdict);
    this.refresh();
    return verdict;
  }

  private step(kind: 'undo' | 'redo') {
    const label = this.host[kind]();
    this.refresh();
    return label;
  }

  /** The stored drawing changed. Drop selected lines and vertices that no longer exist. */
  refresh() {
    const drawing = this.host.drawing(), { ids, vertices } = this.state.selection;
    const keep = ids.filter(id => drawing.get(id));
    const points = new Map([...vertices].flatMap(([id, set]) => {
      const entity = drawing.get(id), count = entity ? pathNodes(entity.path).length : 0, left = [...set].filter(i => i < count);
      return left.length ? [[id, new Set(left)] as const] : [];
    }));
    this.change({ selection: { ids: keep, vertices: points } });
  }

  describePosition(p: Vec) {
    const xy = this.host.drawingFrame()?.toDrawing(p);
    if (xy) return `X ${xy[0].toFixed(3)}, Y ${xy[1].toFixed(3)}`;
    const [lng, lat] = this.host.drawing().frame.toLngLat(p);
    return `${lat.toFixed(8)}, ${lng.toFixed(8)}`;
  }

  // ---- Running commands ------------------------------------------------------------------------------------------

  get busy() { return this.run !== null; }

  start(command: CommandDefinition, log = true) {
    // Every way to run a command ends here, so this is where a switched-off tool is refused.
    if (!this.registry.allows(command)) { this.say(`${command.name} is switched off by the administrator.`, 'error'); return; }
    if (this.run && !command.transparent) this.cancel(false);
    if (log) this.say(command.name, 'command');
    if (!command.transparent && !['UNDO', 'REDO', 'SAVE', 'SAVEAS', 'CHECKPOINT', 'SECTION', 'NOTE', 'XREF', 'OPEN'].includes(command.name)) this.lastCommand = command;
    this.launch(command.name, command.run(this.context));
  }

  private launch(name: string | null, run: Run) {
    if (this.run && this.state.prompt) this.paused.push({ command: this.state.command, run: this.run, prompt: this.state.prompt });
    this.run = run;
    this.midpoint = null;
    this.change({ command: name, prompt: null, window: null, override: null });
    this.advance(() => run.next());
  }

  private advance(step: () => IteratorResult<Prompt, void>) {
    const run = this.run;
    let result: IteratorResult<Prompt, void>;
    try {
      result = step();
    } catch (error) {
      // A command that fails has not committed anything in this step. Report it and carry on with a clean state.
      this.run = null;
      this.finish();
      this.say(`The command stopped because of an internal error: ${error instanceof Error ? error.message : String(error)}`, 'error');
      return;
    }
    if (this.run !== run) return;
    if (result.done) { this.run = null; this.finish(); return; }
    this.change({ prompt: result.value, window: null });
    if (this.cursor) this.hover(this.cursor.raw, this.cursor.pixel);
  }

  /** Back to the command that was waiting, or to no command. */
  private finish() {
    this.acquired = [];
    this.midpoint = null;
    const previous = this.paused.pop();
    if (previous) {
      this.run = previous.run;
      this.change({ command: previous.command, prompt: previous.prompt, window: null, override: null });
      return;
    }
    const { ids } = this.state.selection;
    if (ids.length) this.lastSelection = this.state.selection;
    this.change({ command: null, prompt: null, window: null, override: null });
    if (this.cursor) this.hover(this.cursor.raw, this.cursor.pixel);
  }

  /** Stop the running command. Nothing it was preparing is kept, because nothing is stored before it is confirmed. */
  cancel(log = true) {
    if (!this.run) return;
    const run = this.run;
    this.run = null;
    run.return();
    this.paused = [];
    if (log) this.say('*Cancel*');
    this.finish();
  }

  escape() {
    if (this.state.window) this.change({ window: null });
    else if (this.state.override || this.midpoint) { this.midpoint = null; this.change({ override: null }); }
    else if (this.run) this.cancel();
    else if (this.state.selection.ids.length || this.state.selection.vertices.size) this.clearSelection();
    this.moveCursor(this.cursor && { ...this.cursor, grip: null });
  }

  private send(input: Input) {
    const { run } = this, { prompt } = this.state;
    if (!run || !prompt) return;
    if (input.kind === 'point') this.lastPoint = input.at;
    this.midpoint = null;
    if (this.state.override) this.change({ override: null });
    this.advance(() => run.next(input));
  }

  /** Enter or Space: accept the default, finish the list, or repeat the last command when none is running. */
  enter() {
    const { prompt } = this.state;
    if (!this.run) { if (this.lastCommand) this.start(this.lastCommand); return; }
    if (!prompt) return;
    if (prompt.fallback) this.say(`${promptText(prompt)} ${prompt.fallback}`, 'prompt');
    this.send({ kind: 'enter' });
  }

  /** A line typed on the command line. */
  submit(raw: string) {
    const text = raw.trim();
    if (!text) { this.enter(); return; }
    if (text.startsWith("'") || !this.run) {
      const command = this.registry.find(text.replace(/^'/, ''));
      if (command && (!this.run || command.transparent)) this.start(command);
      else if (command) this.say(`${command.name} cannot run inside another command. Press Escape first.`, 'error');
      else this.say(`Unknown command "${text}". Press F2 for the history or type part of a name to see suggestions.`, 'error');
      return;
    }
    const prompt = this.state.prompt!;
    this.say(`${promptText(prompt)} ${text}`, 'prompt');
    const word = text.toUpperCase();
    const choice = prompt.options?.find(item => item.key === word || (word.length >= 2 && item.name.toUpperCase().startsWith(word)) || item.name.toUpperCase() === word);
    if (choice) { this.send({ kind: 'option', key: choice.key }); return; }
    if (this.overrideByName(word)) return;
    const value = this.typedInput(text, prompt);
    if (typeof value === 'string') this.say(value, 'error'); else this.send(value);
  }

  private typedInput(text: string, prompt: Prompt): Input | string {
    const typed = parseInput(text, this.host.unit()), { frame } = this.host.drawing();
    const wantsPoint = prompt.accepts.includes('point'), wantsNumber = prompt.accepts.includes('number');
    if (typed.kind === 'error') return typed.message;
    if (typed.kind === 'number') {
      if (wantsNumber) {
        const value = prompt.quantity === 'angle' ? typed.value * Math.PI / 180 : prompt.quantity === 'number' ? typed.value : typed.metres;
        return { kind: 'number', value };
      }
      // Direct distance entry: a number at a point prompt goes that far towards the cursor.
      const direction = prompt.base && this.cursor && unitVector(sub(this.cursor.at.p, prompt.base));
      if (wantsPoint && direction) return { kind: 'point', at: node(add(prompt.base!, mul(direction, typed.metres))) };
      return wantsPoint ? 'Move the cursor to show the direction first, or type a coordinate such as @10,5.' : 'A number is not expected here.';
    }
    if (typed.kind === 'word') {
      const choices = prompt.options?.map(item => item.name).join(', ');
      return `"${typed.text}" is not valid here.${choices ? ` Options: ${choices}.` : ''}`;
    }
    if (!wantsPoint) return 'A coordinate is not expected here.';
    if (typed.kind === 'geographic') return { kind: 'point', at: node(frame.toLocal(typed.point), typed.point) };
    if (typed.kind === 'relative') {
      const from = prompt.base ?? this.lastPoint?.p;
      return from ? { kind: 'point', at: node(add(from, typed.offset)) } : 'There is no last point to measure from. Type an absolute coordinate.';
    }
    const system = this.host.drawingFrame();
    if (!system) return 'Absolute X,Y is not available because the drawing coordinates of this run are not verified. Use @dx,dy or LL latitude,longitude.';
    const p = system.toWork(typed.drawing);
    return p ? { kind: 'point', at: node(p) } : `That coordinate is outside the project area. Check that it is in ${system.crs.name}.`;
  }

  // ---- Snapping and the cursor -----------------------------------------------------------------------------------

  /** Use one snap mode for the next point only. */
  override(mode: SessionState['override']) {
    this.midpoint = null;
    this.change({ override: mode });
    if (mode === 'M2P') this.say('First point of mid');
    if (this.cursor) this.hover(this.cursor.raw, this.cursor.pixel);
  }

  private overrideByName(word: string) {
    const names: Record<string, SnapMode | 'M2P' | 'NONE'> = { ...Object.fromEntries(['END', 'MID', 'INT', 'CEN', 'GCEN', 'NOD', 'QUA', 'INS', 'PER', 'TAN', 'NEA', 'EXT', 'PAR', 'APP'].map(m => [m, m as SnapMode])), M2P: 'M2P', MTP: 'M2P', NON: 'NONE', NONE: 'NONE' };
    const mode = names[word];
    if (!mode || !this.state.prompt?.accepts.includes('point')) return false;
    this.override(mode);
    return true;
  }

  private snapAt(raw: Vec, pixel: number): Snap | null {
    const { override, prompt } = this.state, { settings, host } = this;
    const asksPoint = prompt?.accepts.includes('point') || (prompt?.accepts.includes('object') && prompt.state === 'place');
    if (!asksPoint || prompt?.plan || override === 'NONE' || (!settings.snap && !override)) return null;
    const single = override && override !== 'M2P' ? [override] : null;
    const layer = host.layer(), steps = settings.polar ? Math.round(360 / settings.polarStepDeg) : 4;
    return snapTo({
      cursor: raw, pixel, aperturePx: settings.aperturePx, modes: new Set(single ?? settings.modes), drawing: host.drawing(), references: host.references() ?? undefined,
      accept: entity => host.layerVisible(entity.layer) && (settings.crossLayer || entity.layer === layer),
      points: host.snapPoints(), from: prompt?.base, previous: this.cursor?.snap,
      acquired: settings.tracking ? this.acquired : [], trackAngles: settings.tracking && !single ? Array.from({ length: Math.ceil(steps / 2) }, (_, i) => i * 2 * Math.PI / steps) : [],
    });
  }

  /** The pointer moved. `pixel` is how many metres one screen pixel covers. */
  hover(raw: Vec, pixel: number) {
    const { prompt } = this.state, snap = this.snapAt(raw, pixel), { settings } = this;
    const system = settings.gridSnap ? this.host.drawingFrame() : null;
    const aided = snap ? { p: snap.p, angle: null } : prompt?.accepts.includes('point') ? aidCursor(raw, prompt.base, pixel, {
      ortho: settings.ortho, polarStep: settings.polar ? settings.polarStepDeg * Math.PI / 180 : null,
      grid: settings.gridSnap ? { spacing: settings.gridSpacingM, origin: [0, 0], ...(system && { nearest: (p: Vec) => nearestGridPoint(p, settings.gridSpacingM, system) }) } : null,
    }) : { p: raw, angle: null };
    const at = snap ? node(snap.p, snap.ll) : node(aided.p);
    const wants = prompt?.accepts ?? ['objects'];
    const accept = prompt?.accept ?? ((entity: Entity) => this.editable(entity));
    const pick = wants.includes('object') || wants.includes('objects') ? this.host.drawing().pick(snap && prompt ? snap.p : raw, PICK_PX * pixel, accept) : null;
    this.moveCursor({ raw, at, snap, angle: aided.angle, pick, pixel, grip: prompt ? null : this.gripAt(raw, pixel), acquired: this.acquired });
  }

  leave() { this.moveCursor(null); }

  /** The cursor rested on a snap. Remember it, so extension and tracking lines can start there. Resting again forgets it. */
  dwell() {
    const { cursor } = this;
    if (!this.settings.tracking || !cursor?.snap || cursor.snap.visual || cursor.snap.kind === 'NEA') return;
    const { p } = cursor.snap, known = this.acquired.filter(item => dist(item.p, p) > SAME_POINT_M);
    this.acquired = known.length < this.acquired.length ? known
      : [...known, acquire(this.host.drawing(), p, entity => this.host.layerVisible(entity.layer))].slice(-MAX_ACQUIRED);
    this.moveCursor({ ...cursor, acquired: this.acquired });
  }

  /** What the running command would do if the user clicked now. */
  preview(): Preview | null {
    const { prompt } = this.state, { cursor } = this;
    if (!prompt?.preview) return null;
    try {
      return prompt.preview(cursor) ?? null;
    } catch {
      // Positions that give no valid geometry simply have no preview.
      return null;
    }
  }

  // ---- Clicks and selection --------------------------------------------------------------------------------------

  click(raw: Vec, pixel: number, shift = false) {
    this.hover(raw, pixel);
    const { prompt, window } = this.state, cursor = this.cursor!;
    if (window) { this.closeWindow(raw, shift); return; }
    if (prompt?.plan) { this.enter(); return; }
    if (!prompt) {
      if (cursor.grip) { this.clickGrip(cursor.grip, shift); return; }
      if (cursor.pick) this.toggle(cursor.pick.entity.id, shift); else this.change({ window: raw });
      return;
    }
    if (prompt.accepts.includes('object') && cursor.pick) { this.send({ kind: 'object', pick: cursor.pick }); return; }
    if (prompt.accepts.includes('point')) {
      if (this.state.override === 'M2P') {
        if (!this.midpoint) { this.midpoint = cursor.at.p; this.say('Second point of mid'); return; }
        this.send({ kind: 'point', at: node([(this.midpoint[0] + cursor.at.p[0]) / 2, (this.midpoint[1] + cursor.at.p[1]) / 2]) });
        return;
      }
      if (this.state.override && !cursor.snap) { this.say('Nothing to snap to here.', 'error'); return; }
      this.send({ kind: 'point', at: cursor.at });
      return;
    }
    if (prompt.vertices) {
      const vertex = this.vertexAt(raw, PICK_PX * pixel);
      if (vertex) this.send({ kind: 'objects', ids: [vertex.id], remove: shift, box: around(vertex.p, SAME_POINT_M) }); else this.change({ window: raw });
      return;
    }
    if (prompt.accepts.includes('objects')) {
      if (cursor.pick) this.send({ kind: 'objects', ids: [cursor.pick.entity.id], remove: shift }); else this.change({ window: raw });
      return;
    }
    if (prompt.accepts.includes('object')) this.say('No line here. Click closer to one.', 'error');
  }

  /** The nearest vertex of the lines the prompt lets the user pick. */
  private vertexAt(p: Vec, reach: number): { id: string; p: Vec } | null {
    let best: { id: string; p: Vec } | null = null;
    for (const entity of this.host.drawing().entitiesIn(around(p, reach))) {
      if (!(this.state.prompt?.accept ?? (item => this.editable(item)))(entity)) continue;
      const index = nearestNode(entity.path, p, best ? dist(best.p, p) : reach);
      if (index !== null) best = { id: entity.id, p: pathNodes(entity.path)[index].p };
    }
    return best;
  }

  /** Start a selection window at the given corner, for dragging. */
  openWindow(corner: Vec) {
    const { prompt } = this.state;
    if (!prompt || prompt.accepts.includes('objects')) this.change({ window: corner });
  }

  /** Left to right takes lines that are fully inside. Right to left, or when vertices are asked for, also takes lines that only touch the window. */
  closeWindow(corner: Vec, shift = false) {
    const { window, prompt } = this.state;
    if (!window) return;
    const crossing = corner[0] < window[0] || !!prompt?.vertices;
    const box: Box = { minX: Math.min(window[0], corner[0]), minY: Math.min(window[1], corner[1]), maxX: Math.max(window[0], corner[0]), maxY: Math.max(window[1], corner[1]) };
    const accept = prompt?.accept ?? ((entity: Entity) => this.editable(entity));
    const ids = this.host.drawing().entitiesIn(box).filter(entity => accept(entity) && (crossing ? touchesBox(entity.path, box) : insideBox(entity.path, box))).map(entity => entity.id);
    this.change({ window: null });
    if (prompt) { this.send({ kind: 'objects', ids, remove: shift, box, crossing }); return; }
    const current = new Set(this.state.selection.ids);
    for (const id of ids) if (shift && this.settings.pickAdd) current.delete(id); else current.add(id);
    if (!ids.length && !shift) current.clear();
    this.select(this.settings.pickAdd || shift ? [...current] : ids);
  }

  private toggle(id: string, shift: boolean) {
    const { ids } = this.state.selection, has = ids.includes(id);
    if (this.settings.pickAdd) this.select(shift ? ids.filter(other => other !== id) : has ? ids : [...ids, id]);
    else this.select(!shift ? [id] : has ? ids.filter(other => other !== id) : [...ids, id]);
  }

  select(ids: readonly string[], vertices: Selection['vertices'] = new Map()) {
    const drawing = this.host.drawing(), valid = ids.filter(id => drawing.get(id));
    this.change({ selection: { ids: valid, vertices: new Map([...vertices].filter(([id, set]) => set.size && drawing.get(id))) } });
  }

  clearSelection() { this.select([]); }
  selectPrevious() { this.select(this.lastSelection.ids); }
  selectAll() { this.select([...this.host.drawing().all()].filter(entity => this.editable(entity)).map(entity => entity.id)); }

  /** Grips are shown on selected lines. Middle grips are left out when they would crowd the vertices. */
  grips(pixel: number): { target: GripTarget; p: Vec; selected: boolean }[] {
    const { ids, vertices } = this.state.selection, drawing = this.host.drawing();
    return ids.slice(0, 200).flatMap(id => {
      const entity = drawing.get(id);
      if (!entity) return [];
      const chosen = vertices.get(id);
      const grips = pathNodes(entity.path).map(({ p }, index) => ({ target: { id, kind: 'vertex' as const, index }, p, selected: !!chosen?.has(index) }));
      const middles = entity.path.els.flatMap((el, index) => dist(el.a.p, el.b.p) > 40 * pixel ? [{ target: { id, kind: 'middle' as const, index }, p: pointAt(el, 0.5), selected: false }] : []);
      return [...grips, ...middles];
    });
  }

  private gripAt(raw: Vec, pixel: number): GripTarget | null {
    if (!this.state.selection.ids.length) return null;
    let best: GripTarget | null = null, gap = GRIP_PX * pixel;
    for (const { target, p } of this.grips(pixel)) {
      const size = dist(p, raw);
      if (size < gap) { gap = size; best = target; }
    }
    return best;
  }

  /** A click on a grip moves it. With Shift it adds the vertex to the selected ones, which then move together. */
  private clickGrip(target: GripTarget, shift: boolean) {
    const { ids, vertices } = this.state.selection;
    if (target.kind === 'vertex' && shift) {
      const set = new Set(vertices.get(target.id));
      if (set.has(target.index)) set.delete(target.index); else set.add(target.index);
      this.select(ids, new Map([...vertices, [target.id, set]]));
      return;
    }
    this.startGrip(target);
  }

  startGrip(target: GripTarget) {
    const { vertices } = this.state.selection;
    const together = target.kind === 'vertex' && vertices.get(target.id)?.has(target.index);
    const others: GripTarget[] = together ? [...vertices].flatMap(([id, set]) => [...set].map(index => ({ id, kind: 'vertex' as const, index })))
      .filter(other => other.id !== target.id || other.index !== target.index) : [];
    this.launch('GRIP', gripEdit([target, ...others])(this.context));
  }

  previewOf(plan: EditPlan) { return previewPlan(this.host.drawing(), plan); }
}

export const promptText = ({ text, options, fallback }: Prompt) =>
  `${text}${options?.length ? ` [${options.map(item => item.name).join('/')}]` : ''}${fallback ? ` <${fallback}>` : ''}:`;

function insideBox(path: Path, box: Box) {
  return path.els.every(el => { const b = elementBox(el); return b.minX >= box.minX && b.maxX <= box.maxX && b.minY >= box.minY && b.maxY <= box.maxY; });
}

function touchesBox(path: Path, box: Box) {
  const corners: Vec[] = [[box.minX, box.minY], [box.maxX, box.minY], [box.maxX, box.maxY], [box.minX, box.maxY]];
  const sides = corners.map((p, i) => line(node(p), node(corners[(i + 1) % 4])));
  return path.els.some(el => {
    if (!boxesTouch(elementBox(el), box)) return false;
    const [x, y] = el.a.p;
    return (x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY) || sides.some(side => crossings(el, side).length > 0);
  });
}
