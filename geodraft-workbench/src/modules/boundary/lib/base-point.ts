import type { LngLat } from '../../../shared/types/geo';

/** The two base point fields as typed. */
export interface BaseInput {
  lon: string;
  lat: string;
}

export const EMPTY_BASE: BaseInput = { lon: '', lat: '' };

export interface ParsedBase {
  /** The CAD base point, or null when the fields are empty or wrong. */
  point: LngLat | null;
  /** What is wrong with the fields. Empty when both are blank or both are valid. */
  error: string;
}

/** A plain decimal number: no exponent, hex or `Infinity`, which `Number()` would otherwise accept. */
export const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** Digits kept when a picked or suggested point fills the fields (about a millimetre). */
const PLACES = 8;

export function formatCoordinate(value: number) {
  return value.toFixed(PLACES);
}

export function baseInputOf(point: LngLat | null): BaseInput {
  return point ? { lon: formatCoordinate(point[0]), lat: formatCoordinate(point[1]) } : EMPTY_BASE;
}

/**
 * Read the base point fields. Both blank means no base point, so the engine picks one inside the boundary.
 * One blank or an impossible value is an error, because dropping it quietly would put the drawing's origin somewhere unexpected.
 * The engine rejects a latitude of exactly 90, so this does too.
 */
export function parseBasePoint({ lon, lat }: BaseInput): ParsedBase {
  const x = lon.trim();
  const y = lat.trim();
  if (!x && !y) return { point: null, error: '' };
  const longitude = DECIMAL.test(x) ? Number(x) : NaN;
  const latitude = DECIMAL.test(y) ? Number(y) : NaN;
  if (!(Math.abs(longitude) <= 180) || !(Math.abs(latitude) < 90)) {
    return { point: null, error: 'Enter a longitude between -180 and 180 and a latitude between -90 and 90.' };
  }
  return { point: [longitude, latitude], error: '' };
}
