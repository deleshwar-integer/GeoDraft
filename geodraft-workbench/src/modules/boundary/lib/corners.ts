import type { LngLat } from '../../../shared/types/geo';
import { DECIMAL, formatCoordinate } from './base-point';

const MIN_CORNERS = 3;

/**
 * Read the DA corner box: one "longitude, latitude" pair per line, in perimeter order. A last line that repeats
 * the first closes the ring itself, so it is dropped. Throws a message that names the line at fault.
 */
export function parseCorners(text: string): LngLat[] {
  const corners: LngLat[] = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim()) return;
    const parts = line.split(',').map(part => part.trim());
    const [lng, lat] = parts.map(part => DECIMAL.test(part) ? Number(part) : NaN);
    if (parts.length !== 2 || !(Math.abs(lng) <= 180) || !(Math.abs(lat) <= 90)) {
      throw new Error(`Enter a valid longitude, latitude pair on line ${index + 1}.`);
    }
    corners.push([lng, lat]);
  });
  const first = corners[0];
  const last = corners.at(-1);
  if (first && last && corners.length > 1 && first[0] === last[0] && first[1] === last[1]) corners.pop();
  if (corners.length < MIN_CORNERS) throw new Error('Enter at least three corners, or draw the area on the map.');
  return corners;
}

/** The corners, or null while the text is blank or not yet a usable area. */
export function tryParseCorners(text: string): LngLat[] | null {
  try {
    return parseCorners(text);
  } catch {
    return null;
  }
}

/** What is wrong with the corner text. Empty for blank text, which is not an error until something needs it. */
export function cornersError(text: string): string {
  if (!text.trim()) return '';
  try {
    parseCorners(text);
    return '';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** A ring as the corner box shows it: the closing point dropped, 8 decimal places (about a millimetre). */
export function formatCorners(ring: readonly LngLat[]): string {
  const first = ring[0];
  const last = ring.at(-1);
  const open = first && last && ring.length > 1 && first[0] === last[0] && first[1] === last[1] ? ring.slice(0, -1) : ring;
  return open.map(([lng, lat]) => `${formatCoordinate(lng)}, ${formatCoordinate(lat)}`).join('\n');
}
