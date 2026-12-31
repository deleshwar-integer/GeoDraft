import { CommandRegistry } from './commands/registry';
import { Drawing, type SourceLine } from './drawing';
import { workFrame } from './geo/work-frame';
import { pathNodes, type Path } from './geometry/path';
import type { Vec } from './geometry/vec';
import { changedLines } from './rules/plan';
import { DraftingSession, type SessionHost } from './session';
import { storedLine } from './stored';

const FT = 0.3048;
export const frame = workFrame([-87.9, 42.4]);

/** A line given in metres in the work frame, stored the way the application stores it. */
export function testLine(id: string, path: Path, layer = 'observed_road_edges', properties: Record<string, unknown> = {}): SourceLine {
  return { id, layer, ...storedLine(path, properties, frame) };
}

/** An application in memory around a drafting session: a document, undo and redo, and nothing else. */
export function testSession(lines: SourceLine[], overrides: Partial<SessionHost> = {}, registry = new CommandRegistry()) {
  let current = lines, nextId = 1;
  const past: { lines: SourceLine[]; label: string }[] = [], future: typeof past = [];
  const drawing = new Drawing(frame, lines), analyzed: string[][] = [], zooms: unknown[] = [];
  const show = (next: SourceLine[]) => { current = next; drawing.update(next); };
  const host: SessionHost = {
    drawing: () => drawing, references: () => null, unit: () => 'foot', snapPoints: () => [], verifiedWidths: () => [], boundary: () => null, section: () => null,
    // A drawing grid that is simply the work frame in feet, shifted by a round number.
    drawingFrame: () => ({
      crs: { id: 'TEST', name: 'Test grid' }, unit: 'foot', maxErrorM: 0,
      toDrawing: ([x, y]) => [1000 + x / FT, 2000 + y / FT], toWork: ([x, y]) => [(x - 1000) * FT, (y - 2000) * FT],
    }),
    layer: () => 'observed_road_edges', layerVisible: () => true, layerLocked: () => false,
    commit(plan) {
      past.push({ lines: current, label: plan.label });
      future.length = 0;
      const changed = new Map(changedLines(drawing, plan).flatMap(line => line.before ? [[line.before.id, line] as const] : []));
      const next = current.flatMap(line => {
        const change = changed.get(line.id);
        return !change ? [line] : change.after ? [{ id: line.id, layer: line.layer, ...storedLine(change.after, change.properties, frame) }] : [];
      });
      const added = plan.changes.flatMap(change => change.type === 'add' ? [{ id: `n${nextId++}`, layer: change.layer, ...storedLine(change.path, change.properties, frame) }] : []);
      show([...next, ...added]);
      return added.map(line => line.id);
    },
    undo() { const step = past.pop(); if (!step) return null; future.push({ lines: current, label: step.label }); show(step.lines); return step.label; },
    redo() { const step = future.pop(); if (!step) return null; past.push({ lines: current, label: step.label }); show(step.lines); return step.label; },
    save: () => true, openDrawings: () => true, saveAs: () => true, makeCheckpoint: () => true, showSections: () => true, writeNote: () => true, showReferences: () => true, zoom: target => { zooms.push(target); }, regenerate: () => {}, toggleLayers: () => true, analyze: ids => { analyzed.push([...ids]); }, ...overrides,
  };
  const session = new DraftingSession(host, registry);
  const pixel = 0.05;
  return {
    session, drawing, host, analyzed, zooms,
    lines: () => current,
    steps: () => past.length,
    /** Vertices in feet, rounded so they can be compared. */
    feet: (id: string) => pathNodes(drawing.get(id)!.path).map(({ p }) => p.map(v => Math.round(v / FT * 1e3) / 1e3 + 0)),
    metres: (id: string) => pathNodes(drawing.get(id)!.path).map(({ p }) => p.map(v => Math.round(v * 1e4) / 1e4 + 0)),
    type: (...texts: string[]) => texts.forEach(text => session.submit(text)),
    click: (...points: Vec[]) => points.forEach(point => session.click(point, pixel)),
    hover: (point: Vec) => session.hover(point, pixel),
    last: () => session.state.history.at(-1),
    log: () => session.state.history.map(line => line.text),
  };
}
