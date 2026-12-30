import { existsSync, readFileSync } from 'node:fs';
import type { FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { Bounds } from '../../../shared/types/geo';
import type { ClipReply, ClipRequest } from './clip-messages';
import { serveClipping } from './clip-worker';
import { packSegments, RoadClipper, type ClipResult, type ClipWorker } from './road-clipper';
import { typeScriptStore, wasmStore } from './segment-store';

const roads = (y = 1): FeatureCollection => ({ type: 'FeatureCollection', features: [
  { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [[-2, y], [4, y]] } },
] });
const VIEW: Bounds = [0, 0, 2, 2];
const settle = () => new Promise(resolve => setTimeout(resolve));

/** The real worker code behind a fake Worker. `hold` keeps its answers back, `crash` stops it. */
function setup({ crashing = false } = {}) {
  const sent: ClipRequest[] = [], results: ClipResult[] = [], failures: string[] = [], held: (() => void)[] = [];
  const state = { started: 0, terminated: 0, hold: false, crash: () => {} };
  const start = (): ClipWorker => {
    state.started++;
    const worker: ClipWorker = {
      onmessage: null, onerror: null, onmessageerror: null,
      postMessage(message: ClipRequest) {
        // As a transfer would: the sender's array is empty afterwards.
        sent.push(structuredClone(message));
        if (crashing) queueMicrotask(() => state.crash());
        else handle(structuredClone(message));
      },
      terminate() { state.terminated++; worker.onmessage = null; worker.onerror = null; },
    };
    const deliver = (data: ClipReply) => worker.onmessage?.call(worker as Worker, { data } as MessageEvent);
    const handle = serveClipping(async () => typeScriptStore(), data => state.hold && data.type !== 'ready' ? held.push(() => deliver(data)) : deliver(data));
    state.crash = () => worker.onerror?.call(worker as Worker, { message: 'worker crashed' } as ErrorEvent);
    return worker;
  };
  const clipper = new RoadClipper(result => results.push(result), reason => failures.push(reason), start);
  return { clipper, sent, results, failures, state, release: () => { state.hold = false; held.splice(0).forEach(send => send()); } };
}
const types = (sent: ClipRequest[]) => sent.map(request => request.type);

describe('road clipper', () => {
  it('starts no worker before the first clip', () => {
    const { clipper, state } = setup();
    clipper.setRoads(roads());
    clipper.setRoads(undefined);
    clipper.dispose();
    expect(state.started).toBe(0);
  });

  it('sends the roads once and then only the bounds', async () => {
    const { clipper, sent, results, state } = setup();
    clipper.setRoads(roads());
    for (const bounds of [VIEW, [0, 0, 1, 2], [0, 0, 3, 2]] as Bounds[]) { clipper.clip(bounds); await settle(); }
    expect(types(sent)).toEqual(['load', 'clip', 'clip', 'clip']);
    expect(results.map(({ segments }) => [...segments])).toEqual([[0, 1, 2, 1], [0, 1, 1, 1], [0, 1, 3, 1]]);
    expect(results[0].engine).toBe('TypeScript worker');
    expect(state.started).toBe(1);
  });

  it('works on one view at a time and then only on the newest', async () => {
    const { clipper, sent, results, state, release } = setup();
    clipper.setRoads(roads());
    state.hold = true;
    for (let east = 1; east <= 5; east++) clipper.clip([0, 0, east, 2]);
    await settle();
    expect(types(sent)).toEqual(['load', 'clip']);
    release();
    await settle();
    expect(types(sent)).toEqual(['load', 'clip', 'clip']);
    // The line ends at 4, so this is the last view, not the second.
    expect([...results.at(-1)!.segments]).toEqual([0, 1, 4, 1]);
  });

  it('ignores answers about roads that were replaced, and frees them in the worker', async () => {
    const { clipper, sent, results, state, release } = setup();
    clipper.setRoads(roads(1));
    state.hold = true;
    clipper.clip(VIEW);
    await settle();
    clipper.setRoads(roads(0.5));
    release();
    await settle();
    expect(results).toEqual([]);
    clipper.clip(VIEW);
    await settle();
    expect(types(sent)).toEqual(['load', 'clip', 'release', 'load', 'clip']);
    expect([...results[0].segments]).toEqual([0, 0.5, 2, 0.5]);
  });

  it('ignores the answer to a cancelled view', async () => {
    const { clipper, results } = setup();
    clipper.setRoads(roads());
    clipper.clip(VIEW);
    clipper.cancel();
    await settle();
    expect(results).toEqual([]);
  });

  it('starts another worker after a crash, with the roads and the newest view', async () => {
    const { clipper, sent, results, failures, state } = setup();
    clipper.setRoads(roads());
    state.hold = true;
    clipper.clip(VIEW);
    await settle();
    state.hold = false;
    state.crash();
    await settle();
    expect(state).toMatchObject({ started: 2, terminated: 1 });
    expect(types(sent)).toEqual(['load', 'clip', 'load', 'clip']);
    expect(results).toHaveLength(1);
    expect(failures).toEqual([]);
  });

  it('gives up with a reason when the worker keeps crashing', async () => {
    const { clipper, failures, state } = setup({ crashing: true });
    clipper.setRoads(roads());
    clipper.clip(VIEW);
    await settle();
    expect(state.started).toBe(3);
    expect(failures).toEqual(['worker crashed']);
  });

  it('reports a clip the worker could not do, and carries on', async () => {
    const replies: ClipReply[] = [];
    const handle = serveClipping(async () => typeScriptStore(), message => replies.push(message));
    handle({ type: 'clip', id: 1, geometry: 1, bounds: VIEW });
    handle({ type: 'load', geometry: 2, segments: packSegments(roads()) });
    handle({ type: 'clip', id: 2, geometry: 2, bounds: VIEW });
    await settle();
    expect(replies.map(reply => reply.type)).toEqual(['ready', 'failed', 'clipped']);
  });
});

const WASM = 'public/geometry/geometry.wasm';
describe.skipIf(!existsSync(WASM))('segments in WASM memory', () => {
  it('clip exactly as TypeScript does, through loads of growing and shrinking size', async () => {
    const script = typeScriptStore(), rust = await wasmStore(readFileSync(WASM));
    let seed = 5;
    const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 * 4 - 2;
    for (const count of [3, 50_000, 10, 120_000, 0, 1_000]) {
      const segments = Float64Array.from({ length: count * 4 }, random);
      script.load(segments);
      rust.load(segments);
      for (const bounds of [[-1, -1, 1, 1], [-9, -9, 9, 9], [5, 5, 6, 6], [0, -1, 0.1, 1]] as Bounds[]) {
        const expected = script.clip(bounds), clipped = rust.clip(bounds);
        expect(clipped.length).toBe(expected.length);
        expect(clipped.every((value, index) => value === expected[index])).toBe(true);
      }
    }
    rust.release();
    expect(rust.clip([-9, -9, 9, 9])).toHaveLength(0);
  });

  it('use the same memory again for every load', async () => {
    const bytes = readFileSync(WASM), { instance } = await WebAssembly.instantiate(bytes);
    const { memory, reserve, clip, release } = instance.exports as unknown as {
      memory: WebAssembly.Memory; reserve(length: number): number; clip(...bounds: Bounds): number; release(): void;
    };
    const round = () => {
      const pointer = reserve(400_000);
      new Float64Array(memory.buffer, pointer, 400_000).fill(0.5);
      clip(0, 0, 1, 1);
      release();
      return memory.buffer.byteLength;
    };
    for (let i = 0; i < 3; i++) round();
    const size = round();
    for (let i = 0; i < 30; i++) expect(round()).toBe(size);
  });
});
