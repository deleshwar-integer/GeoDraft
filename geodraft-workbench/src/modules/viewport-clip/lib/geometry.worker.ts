import type { ClipRequest } from './clip-messages';
import { serveClipping } from './clip-worker';
import { typeScriptStore, wasmStore } from './segment-store';

async function startStore() {
  try {
    const response = await fetch('/geometry/geometry.wasm');
    if (!response.ok) throw new Error('WASM artifact unavailable.');
    return await wasmStore(await response.arrayBuffer());
  } catch {
    return typeScriptStore();
  }
}

const handle = serveClipping(startStore, (message, transfer = []) => self.postMessage(message, { transfer }));
self.onmessage = ({ data }: MessageEvent<ClipRequest>) => handle(data);
