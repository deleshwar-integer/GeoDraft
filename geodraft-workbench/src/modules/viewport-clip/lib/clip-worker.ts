import type { ClipReply, ClipRequest } from './clip-messages';
import type { SegmentStore } from './segment-store';

/** The worker's side of the conversation. Requests are handled in the order they came, also while the store is starting. */
export function serveClipping(start: () => Promise<SegmentStore>, reply: (message: ClipReply, transfer?: Transferable[]) => void) {
  let loaded: number | null = null;
  const starting = start();
  let queue: Promise<unknown> = starting.then(store => reply({ type: 'ready', engine: store.engine }));

  async function handle(request: ClipRequest) {
    const store = await starting;
    if (request.type === 'release') {
      store.release();
      loaded = null;
    } else if (request.type === 'load') {
      loaded = null;
      store.load(request.segments);
      loaded = request.geometry;
    } else {
      if (loaded !== request.geometry) throw new Error('Those roads are not loaded.');
      const started = performance.now();
      const segments = store.clip(request.bounds);
      reply({ type: 'clipped', id: request.id, geometry: request.geometry, segments, ms: performance.now() - started }, [segments.buffer]);
    }
  }

  return (request: ClipRequest) => {
    queue = queue.then(() => handle(request)).catch((error: unknown) => {
      // A failed load shows up in the clip that follows it.
      if (request.type === 'clip') reply({ type: 'failed', id: request.id, reason: error instanceof Error ? error.message : String(error) });
    });
  };
}
