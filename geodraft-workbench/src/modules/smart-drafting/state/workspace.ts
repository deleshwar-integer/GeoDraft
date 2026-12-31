import type { FeatureCollection } from 'geojson';
import { revisionOf, type DraftDocument } from '../../../../shared/draft/draft-document';
import type { DraftTransaction } from '../../../../shared/draft/draft-transactions';
import type { LngLat } from '../../../shared/types/geo';
import { getRunDrafting, type RunDrafting } from '../api/drafting-api';
import { applyPlan, drawingLines, editTag, isRoadLayer, originalLines, outlinesFromCollection, tagLabel } from '../adapter/document';
import { measuredWidths, referenceLines, referencePoints, sourceLayer, verifiedWidths } from '../adapter/references';
import { DIMENSION_LAYER } from '../core/commands/inquire';
import type { ZoomTarget } from '../core/commands/prompt';
import { CommandRegistry, COMMANDS } from '../core/commands/registry';
import { Drawing, OUTLINE_LAYERS, type SourceLine } from '../core/drawing';
import { drawingFrame, type DrawingFrame } from '../core/geo/drawing-frame';
import { isDrawingUnit, type DrawingUnit } from '../core/geo/units';
import { workFrame } from '../core/geo/work-frame';
import type { Box } from '../core/geometry/element';
import { decodePath, type Path } from '../core/geometry/path';
import { roadKey, type VerifiedWidth } from '../core/ops/roads';
import type { EditSection, Verdict } from '../core/rules/check';
import type { EditPlan } from '../core/rules/plan';
import { DraftingSession, type DraftingSettings, type SessionHost } from '../core/session';
import type { SnapPoint } from '../core/snap/snap';
import { loadPreferences, savePreferences, type Preferences } from '../lib/preferences';
import { Keymap } from '../lib/shortcuts';
import { COMPARE_TOOL } from '../lib/tool-names';
import { Store } from '../lib/store';
import { Checks } from './checks';
import { CommandInput } from './command-input';

/** Lines drawn by hand go here unless the engineer picks another layer. */
export const DRAWN_LAYER = 'observed_road_edges';

export interface LayerData { layer: string; visible: boolean; data?: FeatureCollection }

/** What the workspace asks of the application. `dispatch` must have taken effect when it returns. */
export interface WorkspacePorts {
  dispatch(action: { type: 'commit-document'; doc: DraftDocument; tag: string } | { type: 'undo' } | { type: 'redo' }): void;
  current(): { drawingId: string | null; doc: DraftDocument; past: readonly DraftTransaction[]; future: readonly DraftTransaction[]; editArea?: { name: string; area: LngLat[][] } | null };
  layers(): readonly LayerData[];
  /** Returns false when every edit is saved already. */
  save(): boolean;
  showLayer(layer: string, visible: boolean): void;
}

/** All return false when they are not possible now. */
export interface FileActions { open(): boolean; saveAs(): boolean; checkpoint(): boolean; sections(): boolean; note(): boolean; references(): boolean }

/** The map, as far as the workspace needs it. */
export interface ViewPort {
  zoom(target: ZoomTarget): void;
  regenerate(): void;
  /** The visible area in the work frame. */
  area(): Box;
}

type SavedPreferences = Omit<Preferences, 'settings' | 'memory'>;

export type InspectorTab = 'properties' | 'layers' | 'checks' | 'references' | 'verify';

export interface WorkspaceState {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  problem: string | null;
  run: RunDrafting | null;
  preferences: SavedPreferences;
  /** Layer that new lines go to. */
  layer: string;
  /** Reference sources the engineer switched off. */
  hidden: ReadonlySet<string>;
  /** Tools the administrator switched off. */
  disabledTools: ReadonlySet<string>;
  /** The open tab of the inspector. */
  tab: InspectorTab;
  /** Grows whenever the drawing, the layers or the references change. */
  revision: number;
}

const NOWHERE = workFrame([0, 0]);

/**
 * Joins the drafting session to the application: it reads the editor's document, stores confirmed plans in it, and
 * knows the run's coordinates, references and verified widths. The editor's document stays the only copy of the drawing.
 */
export class DraftingWorkspace implements SessionHost {
  readonly store: Store<WorkspaceState>;
  readonly session: DraftingSession;
  readonly checks: Checks;
  readonly input: CommandInput;
  registry: CommandRegistry;
  keymap: Keymap;
  view: ViewPort | null = null;
  private runId: string | null = null;
  private drawingId: string | null = null;
  /** What the page around the workspace does with drawings. Null when it keeps none. */
  files: FileActions | null = null;
  private previousTab: InspectorTab = 'properties';
  private current = new Drawing(NOWHERE);
  private referenceDrawing: Drawing | null = null;
  private frameOfDrawing: DrawingFrame | null = null;
  private da: Path | null = null;
  private limits: { editArea: unknown; frame: unknown; section: EditSection | null } = { editArea: null, frame: null, section: null };
  private widths: readonly VerifiedWidth[] = [];
  private points: readonly SnapPoint[] = [];
  private visible: ReadonlySet<string> = new Set();
  private outlines: { data: FeatureCollection; lines: SourceLine[] }[] = [];
  private referenceInputs: readonly unknown[] = [];
  private followed: readonly unknown[] = [];
  private originals: { inputs: readonly unknown[]; lines: Map<string, SourceLine> } = { inputs: [], lines: new Map() };

  constructor(private readonly ports: WorkspacePorts, preferences = loadPreferences()) {
    const { settings, memory, ...rest } = preferences;
    this.store = new Store<WorkspaceState>({ status: 'idle', problem: null, run: null, preferences: rest, layer: DRAWN_LAYER, hidden: new Set(), disabledTools: new Set(), tab: 'properties', revision: 0 });
    this.registry = new CommandRegistry(COMMANDS, rest.aliases);
    this.keymap = new Keymap(rest.keys);
    this.session = new DraftingSession(this, this.registry, memory);
    this.session.settings = settings;
    this.input = new CommandInput(this.session, () => this.registry);
    this.checks = new Checks(this, () => this.runId);
    let remembered = this.session.state.memory;
    this.session.subscribe(() => {
      if (this.session.state.memory === remembered) return;
      remembered = this.session.state.memory;
      this.keepPreferences();
    });
  }

  // ---- The run and its drawing -------------------------------------------------------------------------------------

  /** Load what the engine knows about a run. Nothing can be drafted before that, because the coordinates are not known. */
  async open(runId: string | null, drawingId = runId) {
    this.session.cancel(false);
    this.session.clearSelection();
    this.checks.reset();
    this.runId = runId;
    this.drawingId = drawingId;
    this.current = new Drawing(NOWHERE);
    this.referenceDrawing = null;
    this.frameOfDrawing = null;
    this.followed = [];
    this.store.set({ status: runId ? 'loading' : 'idle', problem: null, run: null, hidden: new Set() });
    if (!runId) return;
    try {
      const run = await getRunDrafting(runId);
      if (this.drawingId !== drawingId) return;
      this.use(run);
    } catch (error) {
      if (this.drawingId === drawingId) this.store.set({ status: 'failed', problem: error instanceof Error ? error.message : String(error) });
    }
  }

  /** Take over what the engine knows about the open run. */
  use(run: RunDrafting) {
    const frame = workFrame(run.origin, run.grid_angle), first = this.store.get().run === null;
    this.frameOfDrawing = run.drawing && drawingFrame(run.drawing);
    this.da = run.boundary.length > 3 ? decodePath(run.boundary, {}, frame) : null;
    if (first) this.current = new Drawing(frame);
    this.followed = [];
    this.referenceInputs = [];
    this.store.set({ status: 'ready', problem: null, run });
    this.sync();
  }

  async reloadReferences() {
    const { runId, drawingId } = this;
    if (!runId) return;
    const run = await getRunDrafting(runId);
    if (this.drawingId === drawingId) this.use(run);
  }

  /** Follow the editor's document and the layer panel. Only lines that changed are read again. */
  sync() {
    const { run, hidden } = this.store.get(), { doc, drawingId } = this.ports.current();
    const layers = this.ports.layers(), state = [run, hidden, doc, layers];
    if (!run || drawingId !== this.drawingId || state.every((item, i) => item === this.followed[i])) return;
    this.followed = state;
    const drawn = doc.order.some(id => doc.lines[id].manual);
    this.visible = new Set([...layers.filter(item => item.visible).map(item => item.layer), ...(drawn ? [DRAWN_LAYER] : []), DIMENSION_LAYER,
      ...run.sources.map(({ id }) => sourceLayer(id)).filter(id => !hidden.has(id))]);
    this.outlines = layers.flatMap(({ layer, data }) => {
      if (!data || !OUTLINE_LAYERS.includes(layer)) return [];
      return [this.outlines.find(item => item.data === data) ?? { data, lines: outlinesFromCollection(layer, data) }];
    });
    this.current.update(drawingLines(doc, this.outlines.flatMap(item => item.lines)));
    const readOnly = layers.flatMap(({ layer, data, visible }) => data && visible && !isRoadLayer(layer) && !OUTLINE_LAYERS.includes(layer) ? [{ layer, data }] : []);
    const inputs = [run, hidden, ...readOnly.map(item => item.data)];
    if (inputs.length !== this.referenceInputs.length || inputs.some((item, i) => item !== this.referenceInputs[i])) {
      this.referenceInputs = inputs;
      this.referenceDrawing = new Drawing(this.current.frame, referenceLines(run, readOnly));
      this.points = referencePoints(run, this.current.frame, hidden);
    }
    this.widths = [...verifiedWidths(run), ...measuredWidths(this.current.all(), roadKey)];
    this.session.refresh();
    this.store.set({ revision: this.store.get().revision + 1 });
  }

  /** The lines as the run was extracted, for comparing. */
  original(): Map<string, SourceLine> {
    const layers = this.ports.layers().flatMap(({ layer, data }) => data ? [{ layer, data }] : []), inputs = layers.map(item => item.data);
    if (inputs.length !== this.originals.inputs.length || inputs.some((item, i) => item !== this.originals.inputs[i])) this.originals = { inputs, lines: originalLines(layers) };
    return this.originals.lines;
  }

  get documentRevision() { return revisionOf(this.ports.current().doc); }
  get lastOperation() { return this.ports.current().past.at(-1)?.operationId; }
  get canUndo() { return this.ports.current().past.length > 0; }
  get canRedo() { return this.ports.current().future.length > 0; }

  // ---- What the session needs ------------------------------------------------------------------------------------

  drawing = () => this.current;
  references = () => this.referenceDrawing;
  drawingFrame = () => this.frameOfDrawing;
  snapPoints = () => this.points;
  verifiedWidths = () => this.widths;
  boundary = () => this.da;
  section = (): EditSection | null => {
    const { editArea = null } = this.ports.current(), { frame } = this.current;
    if (this.limits.editArea !== editArea || this.limits.frame !== frame) {
      this.limits = { editArea, frame, section: editArea && { name: editArea.name, area: editArea.area.map(ring => ring.map(point => frame.toLocal(point))) } };
    }
    return this.limits.section;
  };
  layer = () => this.store.get().layer;
  layerVisible = (layer: string) => this.visible.has(layer);
  layerLocked = (layer: string) => this.store.get().preferences.locked.includes(layer);

  unit(): DrawingUnit {
    const unit = this.store.get().run?.drawing?.unit;
    return isDrawingUnit(unit) ? unit : 'foot';
  }

  commit(plan: EditPlan, { problems }: Verdict): string[] {
    const { doc, added } = applyPlan(this.ports.current().doc, plan, this.current);
    const checks = problems.length ? `${problems.length} ${problems.length === 1 ? 'warning' : 'warnings'}` : 'checks passed';
    this.ports.dispatch({ type: 'commit-document', doc, tag: editTag(plan, checks) });
    for (const change of plan.changes) if (change.type === 'add' && !this.visible.has(change.layer)) this.ports.showLayer(change.layer, true);
    const old = plan.changes.flatMap(change => change.type === 'add' ? [] : [change.id]), boxes = this.current.bounds(old);
    this.sync();
    this.checks.edited([...old, ...added], boxes, plan);
    return added;
  }

  undo = () => this.step('undo');
  redo = () => this.step('redo');

  private step(type: 'undo' | 'redo'): string | null {
    const { past, future } = this.ports.current(), edit = type === 'undo' ? past.at(-1) : future[0];
    if (!edit) return null;
    const ids = edit.changes.flatMap(change => 'featureId' in change ? [change.featureId] : 'objectId' in change ? [change.objectId] : [change.feature.id]);
    const box = this.current.bounds(ids);
    this.ports.dispatch({ type });
    this.sync();
    this.checks.edited(ids, box);
    return tagLabel(edit.tag, edit.operation);
  }

  save = () => this.ports.save();
  openDrawings = () => this.files?.open() ?? false;
  saveAs = () => this.files?.saveAs() ?? false;
  makeCheckpoint = () => this.files?.checkpoint() ?? false;
  showSections = () => this.files?.sections() ?? false;
  writeNote = () => this.files?.note() ?? false;
  showReferences = () => this.files?.references() ?? false;
  zoom = (target: ZoomTarget) => this.view?.zoom(target);
  regenerate = () => this.view?.regenerate();
  showTab = (tab: InspectorTab) => {
    const { tab: current } = this.store.get();
    if (current !== 'layers') this.previousTab = current;
    this.store.set({ tab });
  };
  /** Open the list of layers, or go back to the tab that was open before it. */
  toggleLayers = () => {
    const open = this.store.get().tab !== 'layers';
    this.showTab(open ? 'layers' : this.previousTab);
    return open;
  };
  analyze = (ids: readonly string[]) => void this.checks.run(ids.length ? { ids } : 'view');

  // ---- Settings ----------------------------------------------------------------------------------------------------

  configure(changes: Partial<DraftingSettings>) {
    this.session.configure(changes);
    this.keepPreferences();
  }

  prefer(changes: Partial<SavedPreferences>) {
    const preferences = { ...this.store.get().preferences, ...changes };
    this.store.set({ preferences });
    if (changes.aliases) this.renewRegistry();
    if (changes.keys) this.keymap = new Keymap(changes.keys);
    this.keepPreferences();
  }

  /** Take over which tools the administrator switched off. A command that is already running may finish. */
  restrict(disabledTools: ReadonlySet<string>) {
    this.store.set({ disabledTools });
    this.renewRegistry();
  }

  private renewRegistry() {
    const { preferences, disabledTools } = this.store.get();
    this.registry = new CommandRegistry(COMMANDS, preferences.aliases, disabledTools);
    this.session.useRegistry(this.registry);
  }

  allows = (tool: string) => !this.store.get().disabledTools.has(tool);
  /** Whether the extracted lines are drawn under the edited ones. */
  get comparing() { return this.store.get().preferences.compare && this.allows(COMPARE_TOOL); }

  private keepPreferences() {
    savePreferences({ ...this.store.get().preferences, settings: this.session.settings, memory: this.session.state.memory });
  }

  setLayer(layer: string) {
    this.store.set({ layer });
    if (!this.visible.has(layer)) this.ports.showLayer(layer, true);
  }

  showSource(id: string, visible: boolean) {
    const hidden = new Set(this.store.get().hidden);
    if (visible) hidden.delete(sourceLayer(id)); else hidden.add(sourceLayer(id));
    this.store.set({ hidden });
    this.sync();
  }

  toggleLock(layer: string) {
    const { locked } = this.store.get().preferences;
    this.prefer({ locked: locked.includes(layer) ? locked.filter(item => item !== layer) : [...locked, layer] });
  }
}
