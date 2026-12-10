import type { LngLat } from '../../../shared/types/geo';

/** A plain decimal number: no exponent, hex or `Infinity`, which `Number()` would otherwise accept. */
const DECIMAL = /^[+-]?(\d+\.?\d*|\.\d+)$/;

/** The map is Web Mercator, which cannot show the poles. */
export const MAX_LATITUDE = 85;

export const COORDINATE_HELP = `Enter latitude, longitude: latitude between -${MAX_LATITUDE} and ${MAX_LATITUDE}, longitude between -180 and 180.`;

export type ParsedCoordinates = { point: LngLat; error?: undefined } | { point?: undefined; error: string };

/**
 * Read "latitude, longitude", the order Google Maps copies. The two numbers may be separated by a comma, a semicolon
 * or spaces. Anything else, including a missing number or one out of range, is an error with a message. The result is
 * a point in the workbench's own order, longitude first.
 */
export function parseLatLng(text: string): ParsedCoordinates {
  const parts = text.trim().split(/[\s,;]+/).filter(Boolean);
  if (parts.length !== 2 || !parts.every(part => DECIMAL.test(part))) return { error: COORDINATE_HELP };
  const [lat, lng] = parts.map(Number);
  if (Math.abs(lat) > MAX_LATITUDE || Math.abs(lng) > 180) return { error: COORDINATE_HELP };
  return { point: [lng, lat] };
}

/** A place as the pin shows it, each number named: 6 decimal places, about 10 cm. */
export function formatPoint([lng, lat]: LngLat) {
  return `Lat ${lat.toFixed(6)} · Lng ${lng.toFixed(6)}`;
}
