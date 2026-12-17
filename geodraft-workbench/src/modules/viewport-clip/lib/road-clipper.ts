import type { FeatureCollection, Position } from 'geojson';
import type { Bounds } from '../../../shared/types/geo';
import type { ClipReply, ClipRequest } from './clip-messages';

export interface ClipResult {
  segments: Float64Array;
  engine: string;
  ms: number;
}

/** The parts of a Worker the clipper uses. */
export type ClipWorker = Pick<Worker, 'postMessage' | 'terminate' | 'onmessage' | 'onerror' | 'onmessageerror'>;

/** A worker that stops this often without answering once is not started again. */
const MAX_RESTARTS = 2;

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

const startWorker = (): ClipWorker => new Worker(new URL('./geometry.worker.ts', import.meta.url), { type: 'module' });

/**
 * Clips the mapped roads to the visible area in a worker. The worker starts with the first clip and stays. It gets the
 * roads once, and after that only the bounds of each view. One view is worked on at a time: while the worker is busy,
 * only the newest view waits.
 */
export class RoadClipper {
  private readonly onResult: (result: ClipResult) => void;
  private readonly onFailure: (reason: string) => void;
  private readonly start: () => ClipWorker;
  private worker: ClipWorker | null = null;
  private engine = '';
  private roads: FeatureCollection | undefined;
  private geometry = 0;
  private loaded = false;
  private lastId = 0;
  private working: { id: number; bounds: Bounds } | null = null;
  private waiting: Bounds | null = null;
  private restarts = 0;

  constructor(onResult: (result: ClipResult) => void, onFailure: (reason: string) => void, start = startWorker) {
    this.onResult = onResult;
    this.onFailure = onFailure;
    this.start = start;
  }

  setRoads(roads?: FeatureCollection) {
    if (roads === this.roads) return;
    this.roads = roads;
    this.geometry++;
    this.cancel();
    if (this.loaded) this.send({ type: 'release' });
    this.loaded = false;
  }

  clip(bounds: Bounds) {
    this.waiting = bounds;
    this.next();
  }

  /** Ignore the view being worked on and forget the one waiting. */
  cancel() {
    this.lastId++;
    this.waiting = null;
  }

  dispose() {
    this.cancel();
    this.stop();
  }

  private next() {
    if (this.working || !this.waiting) return;
    this.worker ??= this.listen(this.start());
    if (!this.loaded) {
      const segments = packSegments(this.roads);
      this.send({ type: 'load', geometry: this.geometry, segments }, [segments.buffer]);
      this.loaded = true;
    }
    this.working = { id: ++this.lastId, bounds: this.waiting };
    this.waiting = null;
    this.send({ type: 'clip', geometry: this.geometry, ...this.working });
  }

  private send(request: ClipRequest, transfer: Transferable[] = []) {
    this.worker?.postMessage(request, transfer);
  }

  private listen(worker: ClipWorker) {
    worker.onmessage = ({ data }: MessageEvent<ClipReply>) => {
      if (data.type === 'ready') {
        this.engine = data.engine;
        return;
      }
      const current = data.id === this.lastId;
      this.working = null;
      if (data.type === 'failed') {
        if (current) this.onFailure(data.reason);
      } else {
        this.restarts = 0;
        if (current) this.onResult({ segments: data.segments, engine: this.engine, ms: data.ms });
      }
      this.next();
    };
    worker.onerror = event => this.recover(event.message);
    worker.onmessageerror = () => this.recover('A message could not be read.');
    return worker;
  }

  /** The worker stopped. Start another one and give it the newest view, unless that keeps failing. */
  private recover(reason: string) {
    const wanted = this.waiting ?? (this.working?.id === this.lastId ? this.working.bounds : null);
    this.stop();
    if (++this.restarts > MAX_RESTARTS) {
      this.restarts = 0;
      this.waiting = null;
      this.onFailure(reason || 'The clipping worker stopped.');
    } else if (wanted) {
      this.clip(wanted);
    }
  }

  private stop() {
    this.worker?.terminate();
    this.worker = null;
    this.loaded = false;
    this.working = null;
  }
}
