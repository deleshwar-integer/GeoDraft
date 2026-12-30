export const LINE_NAMES: Record<string, string> = {
  plat_row_edges: 'ROW', plat_boc_edges: 'BOC', plat_eoc_edges: 'EOP',
};

/** Screen-space decoration only; never changes geographic vertices or measurements. */
export function inlineNames(points: readonly (readonly [number, number])[]) {
  const lengths = points.slice(1).map((point, i) => Math.hypot(point[0] - points[i][0], point[1] - points[i][1]));
  const total = lengths.reduce((a, b) => a + b, 0);
  if (total < 70) return { dashArray: undefined, labels: [] as { x: number; y: number; angle: number }[] };
  // A line that would end inside a gap looks cut off from the line it joins, so its dashes are stretched to its end.
  const names = Math.floor(total / 240), dash = total % 240 > 200 ? (total - 40 * names) / (names + 1) : 200;
  const distances: number[] = [];
  if (total < 260) distances.push(total / 2);
  else for (let distance = dash + 20; distance + 20 <= total; distance += dash + 40) distances.push(distance);
  const labels = distances.map(distance => {
    let position = 0;
    for (let i = 0; i < lengths.length; i++) {
      if (position + lengths[i] >= distance && lengths[i] > 0) {
        const a = points[i], b = points[i + 1], fraction = (distance - position) / lengths[i];
        let angle = Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI;
        if (angle > 90) angle -= 180;
        if (angle < -90) angle += 180;
        return { x: a[0] + (b[0] - a[0]) * fraction, y: a[1] + (b[1] - a[1]) * fraction, angle };
      }
      position += lengths[i];
    }
    return { x: points[0][0], y: points[0][1], angle: 0 };
  });
  return { labels, dashArray: total < 260 ? `${(total - 40) / 2} 40 ${(total - 40) / 2} 0` : `${dash} 40` };
}

export interface ScreenBox { minX: number; minY: number; maxX: number; maxY: number }

/** The names that fall inside a box of layer pixels, so names far off screen are never built. */
export function labelsInBox<T extends { x: number; y: number }>(labels: readonly T[], box: ScreenBox): T[] {
  return labels.filter(({ x, y }) => x >= box.minX && x <= box.maxX && y >= box.minY && y <= box.maxY);
}
