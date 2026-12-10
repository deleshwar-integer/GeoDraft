import type L from 'leaflet';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { watchGoogleCredit } from './google-credit';

function watch(status: number) {
  vi.stubGlobal('window', globalThis);
  const fetchTile = vi.fn().mockResolvedValue({ status, ok: status === 200 });
  vi.stubGlobal('fetch', fetchTile);
  const events = new Map<string, (event?: unknown) => void>();
  const tiles = {
    on: (name: string, handler: (event?: unknown) => void) => events.set(name, handler),
    off: (name: string) => events.delete(name),
  };
  const map = { attributionControl: { addAttribution: vi.fn(), removeAttribution: vi.fn() }, on: vi.fn(), off: vi.fn() };
  const report = vi.fn();
  const stop = watchGoogleCredit(map as unknown as L.Map, tiles as unknown as L.TileLayer, report);
  return { emit: (name: string, event?: unknown) => events.get(name)?.(event), report, fetchTile, stop };
}

afterEach(() => vi.unstubAllGlobals());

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
