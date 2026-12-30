import type { LngLat } from '../../../../shared/types/geo';
import { toMetres, type DrawingUnit } from '../geo/units';
import { polar, type Vec } from '../geometry/vec';

/** What typed text means, before it is matched to what the command is asking for. Lengths are in metres. */
export type Typed =
  | { kind: 'absolute'; drawing: Vec }
  | { kind: 'relative'; offset: Vec }
  | { kind: 'geographic'; point: LngLat }
  | { kind: 'number'; value: number; metres: number; hasUnit: boolean }
  | { kind: 'word'; text: string };

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?`;
const LENGTH = new RegExp(`^(${NUMBER})\\s*(ftus|ft|m|cm|mm|in|'|")?$`, 'i');
const FEET_INCHES = /^([-+]?)(\d+)'\s*-?\s*(\d+(?:\.\d+)?)"?$/;
const UNIT_METRES: Record<string, number> = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254, '"': 0.0254 };

/** A length such as 10, 10ft, 3.5m or 5'6". A bare number is in drawing units. */
export function parseLength(text: string, unit: DrawingUnit): { value: number; metres: number; hasUnit: boolean } | null {
  const feet = FEET_INCHES.exec(text), footUnit: DrawingUnit = unit === 'US survey foot' ? unit : 'foot';
  if (feet) {
    const value = (feet[1] === '-' ? -1 : 1) * (Number(feet[2]) + Number(feet[3]) / 12);
    return { value, metres: toMetres(value, footUnit), hasUnit: true };
  }
  const match = LENGTH.exec(text);
  if (!match) return null;
  const value = Number(match[1]), suffix = match[2]?.toLowerCase();
  if (!suffix) return { value, metres: toMetres(value, unit), hasUnit: false };
  if (suffix in UNIT_METRES) return { value, metres: value * UNIT_METRES[suffix], hasUnit: true };
  return { value, metres: toMetres(value, suffix === 'ftus' ? 'US survey foot' : footUnit), hasUnit: true };
}

/**
 * Read typed input the way a CAD command line does:
 * `x,y` absolute, `@dx,dy` relative, `@distance<angle` relative polar, `LL lat,lng` geographic, a number, or a word.
 * Returns an error in plain words for input that starts like a coordinate but is not one.
 */
export function parseInput(raw: string, unit: DrawingUnit): Typed | { kind: 'error'; message: string } {
  const text = raw.trim();
  const geographic = /^ll[\s:]\s*(.+)$/i.exec(text);
  if (geographic) {
    const parts = geographic[1].split(/[,\s]+/).map(Number);
    const [lat, lng] = parts;
    if (parts.length !== 2 || !(Math.abs(lat) <= 90) || !(Math.abs(lng) <= 180)) return { kind: 'error', message: 'Type LL followed by latitude, longitude. For example: LL 42.4314, -87.9062' };
    return { kind: 'geographic', point: [lng, lat] };
  }
  const relative = text.startsWith('@'), body = text.replace(/^[@#]\s*/, '');
  if (body.includes('<')) {
    const [distance, angle, ...rest] = body.split('<').map(part => part.trim());
    const length = parseLength(distance, unit), degrees = Number(angle);
    if (!length || !angle || !Number.isFinite(degrees) || rest.length) return { kind: 'error', message: 'Polar input is @distance<angle. For example: @25<90' };
    if (!relative) return { kind: 'error', message: 'Start polar input with @ to measure from the last point. For example: @25<90' };
    return { kind: 'relative', offset: polar(degrees * Math.PI / 180, length.metres) };
  }
  if (body.includes(',')) {
    const parts = body.split(',').map(part => parseLength(part.trim(), unit));
    if (parts.length !== 2 || !parts[0] || !parts[1]) return { kind: 'error', message: 'A coordinate is x,y or @dx,dy. For example: @10,5' };
    if (relative) return { kind: 'relative', offset: [parts[0].metres, parts[1].metres] };
    // Absolute coordinates are the drawing's own numbers, so a unit on them would only be misleading.
    if (parts[0].hasUnit || parts[1].hasUnit) return { kind: 'error', message: 'Absolute coordinates are in drawing units. Leave out the unit.' };
    return { kind: 'absolute', drawing: [parts[0].value, parts[1].value] };
  }
  if (relative) return { kind: 'error', message: 'After @ type dx,dy or distance<angle.' };
  const length = parseLength(text, unit);
  return length ? { kind: 'number', ...length } : { kind: 'word', text };
}
