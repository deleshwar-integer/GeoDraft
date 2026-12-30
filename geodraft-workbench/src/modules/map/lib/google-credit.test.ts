import type L from 'leaflet';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchGoogleCredit } from './google-credit';

function watch(status: number) {
  vi.stubGlobal('window', globalThis);
  const fetchTile = vi.fn().mockResolvedValue({ status, ok: status === 200, json: async()=>({copyright:'Test imagery'}) });
  vi.stubGlobal('fetch', fetchTile);
  const events = new Map<string, (event?: unknown) => void>();
  const retry = vi.fn();
  const failedTile = { isConnected: true, get src() { return '/failed-tile'; }, set src(_value: string) { retry(); } };
  const tiles = {
    on: (name: string, handler: (event?: unknown) => void) => events.set(name, handler),
    off: (name: string) => events.delete(name),
    redraw: vi.fn(),
  };
  const map = {
    getBounds:()=>({getNorth:()=>43,getSouth:()=>42,getEast:()=>-87,getWest:()=>-88}),
    getZoom:()=>19,
    attributionControl: { addAttribution: vi.fn(), removeAttribution: vi.fn() }, on: vi.fn(), off: vi.fn() };
  const report = vi.fn();
  const stop = watchGoogleCredit(map as unknown as L.Map, tiles as unknown as L.TileLayer, report);
  return { emit: (name: string, event?: unknown) => events.get(name)?.(name === 'tileerror' ? { tile: failedTile } : event), report, fetchTile, stop, redraw: retry, layerRedraw: tiles.redraw };
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Google imagery warning', () => {
  it('stays clear when at least one tile in the batch renders', () => {
    const { emit, report, fetchTile, stop } = watch(403);
    emit('loading');
    emit('tileerror', { tile: { src: '/failed-tile' } });
    emit('tileload');
    emit('load');
    expect(fetchTile).not.toHaveBeenCalled();
    expect(report).toHaveBeenLastCalledWith(null);
    stop();
  });

  it('reports a completely failed batch and clears on recovery', async () => {
    const { emit, report, stop } = watch(404);
    emit('loading');
    emit('tileerror', { tile: { src: '/failed-tile' } });
    emit('load');
    await Promise.resolve();
    expect(report).toHaveBeenLastCalledWith('no-imagery');
    emit('loading');
    emit('tileload');
    expect(report).toHaveBeenLastCalledWith(null);
    stop();
  });
});


describe('Google imagery recovery', () => {
  async function fail(emit: (name:string,event?:unknown)=>unknown) {
    emit('loading');
    emit('tileerror',{tile:{src:'/failed-tile'}});
    emit('load');
    await Promise.resolve();
    await Promise.resolve();
  }
  it('retries failed images without redrawing the layer when the diagnostic fetch recovers',async()=>{
    vi.useFakeTimers();
    const {emit,redraw,layerRedraw,stop}=watch(200);
    await fail(emit);
    await vi.advanceTimersByTimeAsync(500);
    expect(redraw).toHaveBeenCalledTimes(1);
    expect(layerRedraw).not.toHaveBeenCalled();
    stop();
  });
  it('retries transient failures twice, then stops',async()=>{
    vi.useFakeTimers();
    const {emit,redraw,stop,report}=watch(502);
    await fail(emit);await vi.advanceTimersByTimeAsync(500);
    await fail(emit);await vi.advanceTimersByTimeAsync(1500);
    await fail(emit);await vi.advanceTimersByTimeAsync(3000);
    expect(redraw).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenLastCalledWith('unavailable');
    stop();
  });
  it('does not automatically retry imagery that is absent',async()=>{
    vi.useFakeTimers();
    const {emit,redraw,stop}=watch(404);
    await fail(emit);await vi.advanceTimersByTimeAsync(2000);
    expect(redraw).not.toHaveBeenCalled();stop();
  });
  it('cancels a pending redraw when a tile loads or the map is removed',async()=>{
    vi.useFakeTimers();
    const {emit,redraw,stop}=watch(502);
    await fail(emit);emit('tileload');
    await vi.advanceTimersByTimeAsync(500);
    expect(redraw).not.toHaveBeenCalled();
    await fail(emit);stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(redraw).not.toHaveBeenCalled();
  });
});
