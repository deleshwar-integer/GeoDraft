import type { FeatureCollection, Position } from 'geojson';
import type { Bounds } from '../../../shared/types/geo';

export interface ClipResult {
  segments: Float64Array;
  engine: string;
  ms: number;
}

/** Flatten every road line into packed [x1, y1, x2, y2, ...] segments. */
export function packSegments(collection?: FeatureCollection) {
  const segments: number[] = [];
  function add(line: Position[]) {
    for (let i = 1; i < line.length; i++) segments.push(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]);
  }
  for (const { geometry } of collection?.features ?? []) {
    if (geometry?.type === 'LineString') add(geometry.coordinates);
    if (geometry?.type === 'MultiLineString') geometry.coordinates.forEach(add);
  }
  return new Float64Array(segments);
}

/** Clips the mapped roads to the visible area in a worker, using Rust/WASM when it is available. */
export class RoadClipper {
  private packed = new Float64Array();
  private latest = 0;
  private readonly worker = new Worker(new URL('./geometry.worker.ts', import.meta.url), { type: 'module' });

  constructor(onResult: (result: ClipResult) => void) {
    this.worker.onmessage = ({ data }: MessageEvent<ClipResult & { id: number }>) => {
      // An answer to an older request is out of date.
      if (data.id === this.latest) onResult({ segments: data.segments, engine: data.engine, ms: data.ms });
    };
  }

  setRoads(collection?: FeatureCollection) {
    this.latest++;
    this.packed = packSegments(collection);
  }

  clip(bounds: Bounds) {
    const input = this.packed.slice();
    this.worker.postMessage({ id: ++this.latest, input, bounds }, [input.buffer]);
  }

  /** Ignore any answer that is still on its way. */
  cancel() {
    this.latest++;
  }

  dispose() {
    this.worker.terminate();
  }
}
