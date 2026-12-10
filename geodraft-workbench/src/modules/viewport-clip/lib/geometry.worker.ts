import type { Bounds } from '../../../shared/types/geo';
import { clipSegments } from './clip-segments';
import { loadWasm } from './wasm-kernel';

type Kernel = typeof clipSegments;
let kernel: Promise<{ clip: Kernel; engine: string }> | undefined;

async function loadKernel() {
  try {
    const response = await fetch('/geometry/geometry.wasm');
    if (!response.ok) throw new Error('WASM artifact unavailable.');
    return { clip: await loadWasm(await response.arrayBuffer()), engine: 'Rust/WASM' };
  } catch {
    return { clip: clipSegments, engine: 'TypeScript worker' };
  }
}

self.onmessage = async ({ data }: MessageEvent<{ id: number; input: Float64Array; bounds: Bounds }>) => {
  const { clip, engine } = await (kernel ??= loadKernel());
  const started = performance.now();
  const segments = clip(data.input, ...data.bounds);
  self.postMessage({ id: data.id, segments, engine, ms: performance.now() - started }, { transfer: [segments.buffer] });
};
