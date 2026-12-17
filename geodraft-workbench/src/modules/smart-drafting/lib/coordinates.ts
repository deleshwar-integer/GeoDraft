export type ReferenceCoordinate = ({ x: number; y: number } | { lat: number; lng: number }) & { label?: string };

/** Coordinates typed one per line: `x, y` in the drawing, or `LL latitude, longitude`, each with an optional label. */
export function readCoordinates(text: string): { points: ReferenceCoordinate[]; problem: string | null } {
  const points: ReferenceCoordinate[] = [];
  for (const [index, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line) continue;
    const match = /^(ll[\s:]+)?([-+\d.]+)(?:\s*,\s*|\s+)([-+\d.]+)(?:[,\s]+(.+))?$/i.exec(line), a = Number(match?.[2]), b = Number(match?.[3]);
    if (!match || !Number.isFinite(a) || !Number.isFinite(b)) return { points: [], problem: `Line ${index + 1} is not a coordinate.` };
    const label = match[4]?.trim();
    points.push({ ...(match[1] ? { lat: a, lng: b } : { x: a, y: b }), ...(label && { label }) });
  }
  return { points, problem: points.length ? null : 'Type at least one coordinate.' };
}
