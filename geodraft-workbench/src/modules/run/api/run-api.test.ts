import { afterEach, expect, it, vi } from 'vitest';
import { getRunReport, previewParcels } from './run-api';

afterEach(() => vi.unstubAllGlobals());
it('unwraps the saved report envelope so parcel results reach the UI', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ report: { parcels: { status: 'success', parcel_count: 244 } }, measurements: null }), { status: 200 })));
  expect((await getRunReport('a'.repeat(32))).parcels?.parcel_count).toBe(244);
});
it('sends explicit parcel options with a base-point preview', async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ geojson: { type: 'FeatureCollection', features: [] }, report: { status: 'unsupported' } }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  await previewParcels({ base_point: [-87.91, 42.43], parcels: { enabled: true, mode: 'public', allow_regrid: false } });
  const args = fetch.mock.calls[0] as unknown as [string, RequestInit];
  expect(args[0]).toBe('/api/parcels/preview');
  expect(JSON.parse(String(args[1].body)).parcels.allow_regrid).toBe(false);
});
