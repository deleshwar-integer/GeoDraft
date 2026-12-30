import { displayPlane, multiples, niceStep, pixelRuns, spacingInUnits, type Plane } from '../core/geo/grid';
import { UNITS } from '../core/geo/units';
import type { Vec } from '../core/geometry/vec';
import type { DraftingWorkspace } from '../state/workspace';
import type { MapView, Pixel } from './view';

type Brush = CanvasRenderingContext2D;

/** Coordinates the grid can be drawn in, as they lie on the screen. */
interface Axes { toPixel(p: Vec): Pixel; fromPixel(p: Pixel): Vec; names: [string, string]; caption: string; suffix: string }

/** Wider than this, a project's X and Y say nothing any more. */
const WIDEST_XY_M = 200_000;
const MAX_LINES = 1000;
const FONT = '500 10px "Instrument Sans", system-ui, sans-serif';

const onScreen = (view: MapView, plane: Plane): Pick<Axes, 'toPixel' | 'fromPixel'> => ({
  toPixel: p => view.toPixel(plane.toWork(p)), fromPixel: p => plane.toDrawing(view.toWork(p)),
});

/** The lines of X and Y at a spacing, one screen pixel wide and without smoothing. */
function traceLines(brush: Brush, view: MapView, axes: Pick<Axes, 'toPixel' | 'fromPixel'>, step: number) {
  const { min, max } = visible(view, axes), xs = multiples(min[0], max[0], step), ys = multiples(min[1], max[1], step);
  if (xs.length > MAX_LINES || ys.length > MAX_LINES) return;
  const scale = brush.getTransform().a, line = (a: Vec, b: Vec) => {
    const [p, q] = [a, b].map(v => axes.toPixel(v).map(value => value * scale) as Pixel);
    for (const run of pixelRuns(p, q)) brush.rect(...run);
  };
  brush.save();
  brush.setTransform(1, 0, 0, 1, 0, 0);
  brush.beginPath();
  for (const x of xs) line([x, min[1]], [x, max[1]]);
  for (const y of ys) line([min[0], y], [max[0], y]);
  brush.fill();
  brush.restore();
}

function visible(view: MapView, { fromPixel }: Pick<Axes, 'fromPixel'>) {
  const [width, height] = view.size(), corners = ([[0, 0], [width, 0], [width, height], [0, height]] as Pixel[]).map(fromPixel);
  const pick = (of: (...values: number[]) => number): Vec => [of(...corners.map(p => p[0])), of(...corners.map(p => p[1]))];
  return { min: pick(Math.min), max: pick(Math.max) };
}

/** The grid of the GRID switch: the spacing that SNAP uses, on whole X and Y of the drawing. */
export function paintSnapGrid(brush: Brush, view: MapView, workspace: DraftingWorkspace, spacingM: number, pixel: number) {
  const frame = workspace.drawingFrame(), plane = frame && displayPlane(frame);
  let step = frame && plane ? spacingInUnits(spacingM, frame) : spacingM;
  const metres = frame && plane ? UNITS[frame.unit].metres : 1;
  // Far out, only every tenth line is drawn, so the grid never covers the map.
  while (step * metres / pixel < 8) step *= 10;
  traceLines(brush, view, onScreen(view, plane ?? { toDrawing: p => p, toWork: p => p }), step);
}

/** X and Y of the open run, or longitude and latitude while there is no run or the view is far wider than one. */
function axesOf(view: MapView, workspace: DraftingWorkspace): Axes {
  const frame = workspace.drawingFrame(), plane = frame && displayPlane(frame), { map } = view, [width] = view.size();
  if (frame && plane && workspace.store.get().status === 'ready' && map.distance(map.containerPointToLatLng([0, 0]), map.containerPointToLatLng([width, 0])) < WIDEST_XY_M)
    return { ...onScreen(view, plane), names: ['X', 'Y'], caption: `${frame.crs.id} \u00b7 ${UNITS[frame.unit].name}`, suffix: '' };
  return {
    toPixel: ([lng, lat]) => view.fromLngLat([lng, lat]),
    fromPixel: ([x, y]) => { const { lng, lat } = map.containerPointToLatLng([x, y]); return [lng, lat]; },
    names: ['E', 'N'], caption: 'Longitude, latitude', suffix: '\u00b0',
  };
}

/** The drawing area under the map, as in a CAD program: grid lines at round coordinates, their values along the edges, and the axes. */
export function paintCadBase(brush: Brush, view: MapView, workspace: DraftingWorkspace, style: CSSStyleDeclaration) {
  const axes = axesOf(view, workspace), [width, height] = view.size(), middle: Pixel = [width / 2, height / 2], colour = style.color;
  // While drafting, the command line lies on the lower edge.
  const foot = height - (parseFloat(style.getPropertyValue('--map-inset-bottom')) || 0);
  const a = axes.fromPixel(middle), b = axes.fromPixel([middle[0] + 100, middle[1]]), perPixel = Math.hypot(b[0] - a[0], b[1] - a[1]) / 100;
  if (!(perPixel > 0) || !Number.isFinite(perPixel)) return;
  const major = niceStep(80 * perPixel), minor = major / 10;
  brush.fillStyle = colour;
  // Every tenth line is numbered, and the one halfway stands out a little, so small steps can be counted.
  for (const [step, strength] of [[minor, 0.12], [major / 2, 0.14], [major, 0.24]]) {
    brush.globalAlpha = strength;
    traceLines(brush, view, axes, step);
  }

  // The values stand on the lower and the left edge, clear of the axes in the corner and of the buttons in the others.
  const { min, max } = visible(view, axes), digits = Math.max(0, -Math.floor(Math.log10(major) + 1e-9)), text = (value: number) => `${value.toFixed(digits)}${axes.suffix}`;
  brush.globalAlpha = 0.75;
  brush.font = FONT;
  brush.textBaseline = 'alphabetic';
  const [, bottom] = axes.fromPixel([middle[0], foot]), [left] = axes.fromPixel([0, middle[1]]);
  for (const x of multiples(min[0], max[0], major)) { const [px] = axes.toPixel([x, bottom]); if (px > 110 && px < width - 330) brush.fillText(text(x), px + 3, foot - 5); }
  for (const y of multiples(min[1], max[1], major)) { const [, py] = axes.toPixel([left, y]); if (py > 60 && py < foot - 90) brush.fillText(text(y), 4, py - 3); }

  const origin: Pixel = [16, foot - 34], at = axes.fromPixel(origin), arm = 30;
  brush.lineWidth = 1.5;
  axes.names.forEach((name, i) => {
    const p = axes.toPixel(i ? [at[0], at[1] + arm * perPixel] : [at[0] + arm * perPixel, at[1]]), length = Math.hypot(p[0] - origin[0], p[1] - origin[1]) || 1;
    const ux = (p[0] - origin[0]) / length, uy = (p[1] - origin[1]) / length, tip: Pixel = [origin[0] + ux * arm, origin[1] + uy * arm];
    brush.globalAlpha = 0.95;
    brush.strokeStyle = brush.fillStyle = i ? '#16a34a' : '#dc2626';
    brush.beginPath();
    brush.moveTo(...origin); brush.lineTo(...tip);
    brush.moveTo(tip[0] - ux * 6 - uy * 3, tip[1] - uy * 6 + ux * 3); brush.lineTo(...tip); brush.lineTo(tip[0] - ux * 6 + uy * 3, tip[1] - uy * 6 - ux * 3);
    brush.stroke();
    brush.fillText(name, tip[0] + ux * 6 - (i ? 3 : 0), tip[1] + uy * 5 + (i ? 0 : 3));
  });
  brush.fillStyle = colour;
  brush.globalAlpha = 0.75;
  brush.fillText(`${axes.caption} \u00b7 grid ${Number(minor.toPrecision(3))}${axes.suffix}`, 10, foot - 18);
  brush.globalAlpha = 1;
}
