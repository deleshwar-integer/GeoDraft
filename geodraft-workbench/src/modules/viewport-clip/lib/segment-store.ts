import type { Bounds } from '../../../shared/types/geo';
import { clipSegments } from './clip-segments.ts';

/** Holds one set of road segments where they are clipped, so a new view needs only its bounds. */
export interface SegmentStore {
  readonly engine: string;
  load(segments: Float64Array): void;
  /** The parts inside the bounds, in an array of their own that the caller may give away. */
  clip(bounds: Bounds): Float64Array<ArrayBuffer>;
  release(): void;
}

export function typeScriptStore(): SegmentStore {
  let loaded = new Float64Array();
  return {
    engine: 'TypeScript worker',
    load: segments => { loaded = new Float64Array(segments); },
    clip: bounds => clipSegments(loaded, ...bounds),
    release: () => { loaded = new Float64Array(); },
  };
}

interface GeometryExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  reserve(length: number): number;
  clip(west: number, south: number, east: number, north: number): number;
  output(): number;
  release(): void;
}

/** Keeps the segments in WASM memory. They are copied in once, and only the clipped part is copied out. */
export async function wasmStore(bytes: BufferSource): Promise<SegmentStore> {
  const { instance } = await WebAssembly.instantiate(bytes);
  const wasm = instance.exports as GeometryExports;
  for (const name of ['reserve', 'clip', 'output', 'release'] as const) {
    if (typeof wasm[name] !== 'function') throw new Error('The WASM file is from another version. Run pnpm run build:wasm.');
  }
  // Reserving and clipping can move or grow the memory, which detaches older views. So make each view after the call.
  const view = (pointer: number, length: number) => new Float64Array(wasm.memory.buffer, pointer, length);
  return {
    engine: 'Rust/WASM',
    load(segments) {
      const pointer = wasm.reserve(segments.length);
      view(pointer, segments.length).set(segments);
    },
    clip(bounds) {
      const length = wasm.clip(...bounds);
      return view(wasm.output(), length).slice();
    },
    release: () => wasm.release(),
  };
}
