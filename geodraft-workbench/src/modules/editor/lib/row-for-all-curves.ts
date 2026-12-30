import { localFrame, type Point2 } from '../../../shared/lib/geo-math';
import type { LngLat } from '../../../shared/types/geo';
import { dot, norm, sub } from './offset-geometry';
import { applyRowAroundCurve, matchRowApproaches, rowAroundCurve } from './row-around-curve';
import { bocOffsetSource, isBoc } from './row-offset';
import type { EditorDocument } from './types';

const SAME_PLACE_M = 0.005;

export interface AllCurvesResult {
  doc: EditorDocument;
  /** The new or changed ROW lines. */
  selected: string[];
  /** BOC curves whose ROW changes. */
  changed: string[];
  /** BOC curves whose ROW already has their shape. */
  current: string[];
  skipped: { id: string; reason: string }[];
  /** Gap in feet at both ends of every changed curve. */
  gaps: Record<string, [number, number]>;
}

/** Whether two paths run in the same place, however many vertices they have there. */
function samePath(a: LngLat[], b: LngLat[]) {
  const frame = localFrame(a[0]), [p, q] = [a, b].map(points => points.map(frame.toLocal));
  const lies = (points: Point2[], path: Point2[]) => points.every(point => path.some((end, i) => {
    if (!i) return false;
    const d = sub(end, path[i - 1]), size = dot(d, d), t = size ? Math.max(0, Math.min(1, dot(sub(point, path[i - 1]), d) / size)) : 0;
    return norm(sub(point, [path[i - 1][0] + d[0] * t, path[i - 1][1] + d[1] * t])) < SAME_PLACE_M;
  }));
  return lies(p, q) && lies(q, p);
}

/** Whether a drawing already has the ROW that was worked out again. Lines are compared by place, as a new one gets a new id. */
function sameRow(before: EditorDocument, after: EditorDocument): boolean {
  if (before.order.length !== after.order.length) return false;
  const old = before.order.filter(id => after.lines[id] !== before.lines[id]).map(id => before.lines[id].points);
  return after.order.filter(id => after.lines[id] !== before.lines[id])
    .every(id => old.some(points => samePath(points, after.lines[id].points)));
}

/** Repeat every BOC corner curve and cul-de-sac in the ROW beside it, each at the gap it already has. `wanted` can leave curves out. */
export function rowForAllCurves(doc: EditorDocument, wanted: (id: string) => boolean = () => true): AllCurvesResult {
  const result: AllCurvesResult = { doc, selected: [], changed: [], current: [], skipped: [], gaps: {} };
  const seen = new Set<string>();
  for (const id of doc.order) {
    const { layer, properties } = doc.lines[id];
    // Only a line with a curve of its own, or a bulb between two edges, can be the source of one.
    if (!(isBoc(layer) || Array.isArray(properties.source_line_ids)) || !(properties.corner_fit_arcs || properties.source_line_ids)) continue;
    const source = bocOffsetSource(result.doc, id);
    if (!source?.curve || seen.has(source.id)) continue;
    seen.add(source.id);
    if (!wanted(source.id)) continue;
    const match = matchRowApproaches(result.doc, source);
    if (!match) { result.skipped.push({ id: source.id, reason: 'No ROW line beside it to take the gap from.' }); continue; }
    const fit = rowAroundCurve(result.doc, source, match), applied = applyRowAroundCurve(result.doc, source.id, fit);
    if (!applied) result.skipped.push({ id: source.id, reason: fit.error });
    else if (sameRow(result.doc, applied.doc)) result.current.push(source.id);
    else {
      result.doc = applied.doc;
      result.changed.push(source.id);
      result.gaps[source.id] = fit.gapsFt;
      result.selected.push(applied.id);
    }
  }
  result.selected = [...new Set(result.selected)].filter(id => result.doc.lines[id]);
  return result;
}
