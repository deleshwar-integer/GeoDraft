/**
 * Clip packed line segments [x1, y1, x2, y2, ...] to a box with the Liang-Barsky method.
 * This file must stay free of imports: the benchmark script loads it directly with Node.
 */
export function clipSegments(input: Float64Array, west: number, south: number, east: number, north: number) {
  const output = new Float64Array(input.length);
  let size = 0;
  for (let i = 0; i + 3 < input.length; i += 4) {
    const x = input[i], y = input[i + 1];
    const dx = input[i + 2] - x, dy = input[i + 3] - y;
    let start = 0, end = 1;
    for (let side = 0; side < 4; side++) {
      const p = side === 0 ? -dx : side === 1 ? dx : side === 2 ? -dy : dy;
      const q = side === 0 ? x - west : side === 1 ? east - x : side === 2 ? y - south : north - y;
      if (p === 0) {
        if (q < 0) { start = Infinity; break; }
      } else if (p < 0) {
        start = Math.max(start, q / p);
      } else {
        end = Math.min(end, q / p);
      }
    }
    if (start <= end) {
      output[size++] = x + start * dx;
      output[size++] = y + start * dy;
      output[size++] = x + end * dx;
      output[size++] = y + end * dy;
    }
  }
  return output.slice(0, size);
}
