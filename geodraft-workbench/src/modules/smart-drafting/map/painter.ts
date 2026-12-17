import type { LngLat } from '../../../shared/types/geo';
import { layerStyle } from '../../layers';
import { chosenCandidate, suggestionPlan } from '../adapter/suggestions';
import { previewPlan, type Preview, type PreviewStyle } from '../core/commands/prompt';
import { DIMENSION_LAYER } from '../core/commands/inquire';
import { lockedNodes, OUTLINE_LAYERS } from '../core/drawing';
import { formatAngle, formatLength } from '../core/geo/units';
import { pathNodes } from '../core/geometry/path';
import { angleOf, dist, sub, type Vec } from '../core/geometry/vec';
import type { CursorState } from '../core/session';
import type { DraftingWorkspace } from '../state/workspace';
import { drawSnapMarker } from './glyphs';
import type { MapView, Pixel } from './view';

type Brush = CanvasRenderingContext2D;

/** Colours on the map. Each has a white edge under it, so it can be seen on imagery and on the street map. */
export const COLOURS = {
  selected: '#1d4ed8', grip: '#1d4ed8', hotGrip: '#dc2626', hover: '#0ea5e9', new: '#15803d', old: '#b91c1c', guide: '#7c3aed', snap: '#c2410c', locked: '#b45309',
  original: '#475569', crosshair: '#111827', grid: 'rgba(71, 85, 105, 0.35)', reference: '#0f766e', window: '#1d4ed8', crossing: '#15803d',
  severity: { high: '#b91c1c', medium: '#c2410c', low: '#475569' },
} as const;
const STYLES: Record<PreviewStyle, { color: string; width: number; dash?: number[] }> = {
  new: { color: COLOURS.new, width: 2.5 }, old: { color: COLOURS.old, width: 1.5, dash: [5, 5] }, guide: { color: COLOURS.guide, width: 1.25, dash: [4, 4] }, highlight: { color: COLOURS.selected, width: 3 },
};
const FONT = '600 11px "Instrument Sans", system-ui, sans-serif';
const MAX_GRID_LINES = 400;
const MAX_MARKS = 1500;
/** From how close computed checkpoints and the names of points are drawn, in metres per pixel. Further out they would cover the map. */
const CHECKPOINTS_FROM = 0.12, POINT_NAMES_FROM = 0.06;

function polyline(brush: Brush, points: readonly Pixel[], color: string, width: number, dash: readonly number[] = []) {
  if (points.length < 2) return;
  brush.beginPath();
  points.forEach(([x, y], i) => i ? brush.lineTo(x, y) : brush.moveTo(x, y));
  brush.lineJoin = 'round';
  brush.setLineDash([]);
  brush.strokeStyle = 'rgba(255, 255, 255, 0.85)';
  brush.lineWidth = width + 2;
  brush.stroke();
  brush.setLineDash([...dash]);
  brush.strokeStyle = color;
  brush.lineWidth = width;
  brush.stroke();
  brush.setLineDash([]);
}

function label(brush: Brush, text: string, [x, y]: Pixel, color = '#111827') {
  brush.font = FONT;
  brush.textBaseline = 'middle';
  const width = brush.measureText(text).width;
  brush.fillStyle = 'rgba(255, 255, 255, 0.94)';
  brush.strokeStyle = 'rgba(15, 23, 42, 0.25)';
  brush.lineWidth = 1;
  brush.beginPath();
  brush.roundRect(x, y - 9, width + 10, 18, 3);
  brush.fill();
  brush.stroke();
  brush.fillStyle = color;
  brush.fillText(text, x + 5, y + 0.5);
}

function square(brush: Brush, [x, y]: Pixel, r: number, fill: string) {
  brush.fillStyle = fill;
  brush.strokeStyle = '#ffffff';
  brush.lineWidth = 1.25;
  brush.fillRect(x - r, y - r, 2 * r, 2 * r);
  brush.strokeRect(x - r, y - r, 2 * r, 2 * r);
}

function drawPreview(brush: Brush, view: MapView, pixel: number, preview: Preview) {
  const order: PreviewStyle[] = ['old', 'guide', 'highlight', 'new'];
  for (const { path, style } of [...preview.paths ?? []].sort((a, b) => order.indexOf(a.style) - order.indexOf(b.style))) {
    const { color, width, dash } = STYLES[style];
    polyline(brush, view.trace(path, pixel), color, width, dash);
  }
  for (const { p, kind } of (preview.marks ?? []).slice(0, MAX_MARKS)) {
    if (kind === 'locked') drawLock(brush, view.toPixel(p));
    else square(brush, view.toPixel(p), 3, kind === 'problem' ? COLOURS.old : kind === 'picked' ? COLOURS.hotGrip : COLOURS.new);
  }
  for (const { p, text } of preview.labels ?? []) { const [x, y] = view.toPixel(p); label(brush, text, [x + 8, y - 12]); }
}

function drawLock(brush: Brush, [x, y]: Pixel) {
  brush.strokeStyle = COLOURS.locked;
  brush.lineWidth = 1.5;
  brush.strokeRect(x - 6, y - 6, 12, 12);
}

function drawGrid(brush: Brush, view: MapView, spacing: number, pixel: number) {
  const { minX, minY, maxX, maxY } = view.area();
  let step = spacing;
  // Far out, only every tenth line is drawn, so the grid never covers the map.
  while (step / pixel < 8) step *= 10;
  if ((maxX - minX) / step > MAX_GRID_LINES || (maxY - minY) / step > MAX_GRID_LINES) return;
  brush.strokeStyle = COLOURS.grid;
  brush.lineWidth = 0.75;
  brush.beginPath();
  const line = (a: Vec, b: Vec) => { const [p, q] = [view.toPixel(a), view.toPixel(b)]; brush.moveTo(...p); brush.lineTo(...q); };
  for (let x = Math.ceil(minX / step) * step; x <= maxX; x += step) line([x, minY], [x, maxY]);
  for (let y = Math.ceil(minY / step) * step; y <= maxY; y += step) line([minX, y], [maxX, y]);
  brush.stroke();
}

/** What only changes with the drawing, the selection or the view: grid, outlines, references, findings, selection and grips. */
export function paintScene(brush: Brush, view: MapView, workspace: DraftingWorkspace) {
  const { session, checks } = workspace, { settings } = session, drawing = workspace.drawing(), area = view.area(), [width, height] = view.size();
  const pixel = view.pixelSize([width / 2, height / 2]), trace = (points: readonly LngLat[]) => points.map(point => view.fromLngLat(point));
  if (settings.grid) drawGrid(brush, view, settings.gridSpacingM, pixel);

  for (const entity of workspace.references()?.entitiesIn(area) ?? []) {
    if (entity.layer.startsWith('reference:') && workspace.layerVisible(entity.layer)) polyline(brush, trace(entity.source.points), COLOURS.reference, 1.25, [2, 4]);
  }
  for (const { p, label: text, computed } of workspace.snapPoints()) {
    if ((computed && pixel > CHECKPOINTS_FROM) || p[0] < area.minX || p[0] > area.maxX || p[1] < area.minY || p[1] > area.maxY) continue;
    const [x, y] = view.toPixel(p);
    brush.strokeStyle = computed ? COLOURS.original : COLOURS.reference;
    brush.lineWidth = computed ? 1 : 2;
    brush.beginPath();
    brush.arc(x, y, computed ? 2.5 : 4, 0, 2 * Math.PI);
    brush.stroke();
    if (pixel < POINT_NAMES_FROM) label(brush, text, [x + 8, y]);
  }

  if (workspace.store.get().preferences.compare) {
    for (const original of workspace.original().values()) {
      if (!workspace.layerVisible(original.layer)) continue;
      const now = drawing.get(original.id)?.source;
      const same = now && (now.points === original.points || (now.points.length === original.points.length && now.points.every(([lng, lat], i) => lng === original.points[i][0] && lat === original.points[i][1])));
      if (!same) polyline(brush, trace(original.points), now ? COLOURS.original : COLOURS.old, 1.5, [7, 5]);
    }
  }

  const { selection } = session.getState();
  for (const id of selection.ids) {
    const entity = drawing.get(id);
    if (!entity) continue;
    polyline(brush, view.trace(entity.path, pixel), COLOURS.selected, 2.5);
    const nodes = pathNodes(entity.path);
    for (const index of lockedNodes(entity)) drawLock(brush, view.toPixel(nodes[index].p));
  }
  for (const { target, p, selected } of session.getState().prompt ? [] : session.grips(pixel)) {
    if (p[0] < area.minX || p[0] > area.maxX || p[1] < area.minY || p[1] > area.maxY) continue;
    const at = view.toPixel(p);
    if (target.kind === 'vertex') square(brush, at, 4, selected ? COLOURS.hotGrip : COLOURS.grip); else square(brush, at, 2.5, COLOURS.hover);
  }

  const { found, decided, focus } = checks.store.get();
  for (const item of checks.open()) {
    if (!item.at || item.id === focus?.id) continue;
    const [x, y] = view.fromLngLat(item.at);
    if (x < -20 || y < -20 || x > width + 20 || y > height + 20) continue;
    brush.strokeStyle = '#ffffff';
    brush.fillStyle = COLOURS.severity[item.severity];
    brush.lineWidth = 1.5;
    brush.beginPath();
    brush.arc(x, y, 5, 0, 2 * Math.PI);
    brush.fill();
    brush.stroke();
  }
  const item = focus && found.find(other => other.id === focus.id);
  if (item && !decided.has(item.id)) {
    const candidate = item.candidates[focus.candidate] ?? chosenCandidate(item), plan = candidate && !checks.outdated(item) ? suggestionPlan(item, candidate, drawing) : null;
    if (plan) drawPreview(brush, view, pixel, previewPlan(drawing, plan));
    else for (const id of item.line_ids) { const entity = drawing.get(id); if (entity) polyline(brush, view.trace(entity.path, pixel), COLOURS.old, 2.5); }
    if (item.at) {
      const [x, y] = view.fromLngLat(item.at);
      brush.strokeStyle = COLOURS.severity[item.severity];
      brush.lineWidth = 2.5;
      brush.beginPath();
      brush.arc(x, y, 16, 0, 2 * Math.PI);
      brush.stroke();
    }
  }
}

/** Outlines and dimensions that the editor does not draw itself. They stay on the map in every step once they are edited. */
export function paintObjects(brush: Brush, view: MapView, workspace: DraftingWorkspace, layers: ReadonlySet<string>) {
  const area = view.area(), [width, height] = view.size(), pixel = view.pixelSize([width / 2, height / 2]);
  for (const entity of workspace.drawing().entitiesIn(area)) {
    if (!layers.has(entity.layer) || !workspace.layerVisible(entity.layer)) continue;
    const points = view.trace(entity.path, pixel), { color, weight, fillOpacity } = layerStyle(entity.layer);
    if (OUTLINE_LAYERS.includes(entity.layer)) {
      brush.beginPath();
      points.forEach(([x, y], i) => i ? brush.lineTo(x, y) : brush.moveTo(x, y));
      brush.closePath();
      brush.globalAlpha = fillOpacity;
      brush.fillStyle = color;
      brush.fill();
      brush.globalAlpha = 1;
      brush.strokeStyle = color;
      brush.lineWidth = weight;
      brush.stroke();
    } else if (entity.layer === DIMENSION_LAYER) {
      polyline(brush, points, COLOURS.reference, 1.25);
      const nodes = pathNodes(entity.path), [a, b] = nodes.length > 3 ? [nodes[1], nodes[2]] : [nodes[0], nodes[nodes.length - 1]];
      const [p, q] = [view.toPixel(a.p), view.toPixel(b.p)];
      label(brush, formatLength(dist(nodes[0].p, nodes[nodes.length - 1].p), workspace.unit()), [(p[0] + q[0]) / 2 + 4, (p[1] + q[1]) / 2 - 12], COLOURS.reference);
    }
  }
}

/** What changes with every mouse move: crosshair, snap marker, guides, the live preview and the values next to the cursor. */
export function paintCursor(brush: Brush, view: MapView, workspace: DraftingWorkspace, cursor: CursorState | null, typed: string) {
  const { session } = workspace, { prompt, window, override } = session.getState(), { settings } = session, [width, height] = view.size();
  const preview = session.preview();
  if (preview) drawPreview(brush, view, cursor?.pixel ?? view.pixelSize([width / 2, height / 2]), preview);
  if (!cursor) return;
  const { pixel, snap, at, pick, grip, acquired, angle } = cursor, place = view.toPixel(at.p), [x, y] = place;
  if (pick && !snap && !window) polyline(brush, view.trace(pick.entity.path, pixel), COLOURS.hover, 2);

  if (window) {
    const corner = view.toPixel(window), opposite = view.toPixel(cursor.raw), crossing = cursor.raw[0] < window[0], color = crossing ? COLOURS.crossing : COLOURS.window;
    // The window follows the work frame, which may be turned a little against the screen.
    const points = [corner, view.toPixel([cursor.raw[0], window[1]]), opposite, view.toPixel([window[0], cursor.raw[1]])];
    brush.beginPath();
    points.forEach((p, i) => i ? brush.lineTo(...p) : brush.moveTo(...p));
    brush.closePath();
    brush.globalAlpha = 0.12;
    brush.fillStyle = color;
    brush.fill();
    brush.globalAlpha = 1;
    polyline(brush, [...points, corner], color, 1.25, crossing ? [5, 4] : []);
  }

  for (const { p } of acquired) {
    const [px, py] = view.toPixel(p);
    brush.strokeStyle = COLOURS.guide;
    brush.lineWidth = 1.5;
    brush.beginPath();
    brush.moveTo(px - 5, py); brush.lineTo(px + 5, py); brush.moveTo(px, py - 5); brush.lineTo(px, py + 5);
    brush.stroke();
  }
  for (const [a, b] of snap?.guides ?? []) polyline(brush, [view.toPixel(a), view.toPixel(b)], COLOURS.guide, 1, [4, 4]);
  if (prompt?.base && angle !== null) polyline(brush, [view.toPixel(prompt.base), place], COLOURS.guide, 1, [2, 4]);

  if (!window) {
    brush.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    const gap = 6;
    for (const [color, weight] of [['rgba(255, 255, 255, 0.75)', 3], [COLOURS.crosshair, 1]] as const) {
      brush.strokeStyle = color;
      brush.lineWidth = weight;
      brush.beginPath();
      brush.moveTo(0, y); brush.lineTo(x - gap, y); brush.moveTo(x + gap, y); brush.lineTo(width, y);
      brush.moveTo(x, 0); brush.lineTo(x, y - gap); brush.moveTo(x, y + gap); brush.lineTo(x, height);
      brush.rect(x - gap, y - gap, 2 * gap, 2 * gap);
      brush.stroke();
    }
  }
  if (grip) {
    const target = session.grips(pixel).find(item => item.target.id === grip.id && item.target.kind === grip.kind && item.target.index === grip.index);
    if (target) square(brush, view.toPixel(target.p), 5, COLOURS.hotGrip);
  }
  if (snap) {
    for (const [color, weight] of [['#ffffff', 4.5], [COLOURS.snap, 2]] as const) {
      brush.strokeStyle = color;
      brush.lineWidth = weight;
      drawSnapMarker(brush, snap.kind, view.toPixel(snap.p));
    }
  }

  const lines: string[] = [];
  if (snap) lines.push(snap.entity && snap.kind !== 'TRACK' ? `${snap.label}${snap.visual ? ' (not a real point)' : ''}` : snap.label);
  else if (override) lines.push(`${override}: nothing here`);
  if (settings.dynamicInput && prompt) {
    if (prompt.accepts.includes('point') && prompt.base) {
      const v = sub(at.p, prompt.base);
      lines.push(`${formatLength(dist(at.p, prompt.base), workspace.unit())} < ${formatAngle(angleOf(v))}`);
    } else if (prompt.accepts.includes('point')) lines.push(session.describePosition(at.p));
    if (typed || !workspace.store.get().preferences.commandLine) lines.push(`${prompt.text}: ${typed}`);
  } else if (typed && (settings.dynamicInput || !workspace.store.get().preferences.commandLine)) lines.push(typed);
  // Stay on the map near its right and lower edges.
  brush.font = FONT;
  const widest = Math.max(0, ...lines.map(text => brush.measureText(text).width)), left = x + 16 + widest + 12 > width ? x - 26 - widest : x + 16;
  const top = y + 20 + lines.length * 20 > height ? y - 20 - lines.length * 20 : y + 20;
  lines.forEach((text, i) => label(brush, text, [left, top + i * 20]));
}
