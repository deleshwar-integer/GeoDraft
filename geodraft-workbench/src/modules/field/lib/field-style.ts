import type { Feature } from 'geojson';

type Properties = Record<string, unknown>;

const propsOf = (feature: Feature): Properties => feature.properties ?? {};

/** One colour per kind of road edge, and one for the survey points themselves. */
const COLORS: Record<string, string> = {
  ROW: '#b64b17',
  BOC: '#007d91',
  EOC: '#7e35bd',
  pdf_curve: '#a33a93',
  boc_midpoint: '#007d91',
};
const POINT_COLOR = '#175b96';

/** Statuses the engine gives lines it estimated rather than measured. */
const ESTIMATED = new Set(['map_preview', 'auto_preview', 'plat_curve_preview']);

export function fieldColor(feature: Feature) {
  const kind = propsOf(feature).feature;
  return typeof kind === 'string' && COLORS[kind] ? COLORS[kind] : POINT_COLOR;
}

/** Estimated edges use the same thin dashed stroke as the drafting map. */
export function fieldLineStyle(feature: Feature) {
  const { status } = propsOf(feature);
  const estimated = typeof status === 'string' && ESTIMATED.has(status);
  return {
    color: fieldColor(feature),
    weight: 1.5,
    dashArray: estimated ? '7 5' : undefined,
  };
}

const has = (value: unknown): value is string | number => value !== undefined && value !== null && value !== '';

/** What hovering a feature says. Plain text: the survey's own words must never reach the page as markup. */
export function fieldTooltip(feature: Feature) {
  const p = propsOf(feature);
  const unit = has(p.unit) ? ` ${p.unit}` : '';
  const point = feature.geometry?.type === 'Point' ? feature.geometry.coordinates : null;
  return [
    p.road,
    p.feature === 'boc_midpoint' ? 'BOC midpoint on mapped centerline'
      : p.status === 'auto_preview' ? `Estimated ${p.feature} from field width and mapped alignment` : null,
    feature.geometry?.type === 'LineString' && typeof p.length === 'number' && p.length > 0
      ? `Length ${p.length.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${unit}` : null,
    has(p.fid) ? `Field point ${p.fid}` : null,
    point ? `Lat ${point[1].toFixed(8)}, Lon ${point[0].toFixed(8)}` : null,
    has(p.row_width) ? `ROW ${p.row_width}${unit}` : null,
    has(p.boc_width) ? `BOC ${p.boc_width}${unit}` : null,
  ].filter(has).join(' | ');
}
