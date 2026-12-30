import { describe, expect, it } from 'vitest';
import { loadingMessage } from './loading-status';

const layer = (name: string, label: string, enabled = true, loading = true) => ({ entry: { name, label }, enabled, loading });

describe('loadingMessage', () => {
  it('says nothing once every switched-on layer has arrived', () => {
    expect(loadingMessage([])).toBeNull();
    expect(loadingMessage([layer('parcels.geojson', 'Parcels', true, false), layer('roads.geojson', 'Roads', false, true)])).toBeNull();
  });

  it('names the parcel trimming while the engine rebuilds the parcel lines', () => {
    expect(loadingMessage([layer('parcels.geojson', 'Parcels')])).toBe('Drawing parcel lines: trimming them at ROW…');
    expect(loadingMessage([layer('parcels.geojson', 'Parcels'), layer('boundary.geojson', 'DA boundary')]))
      .toBe('Drawing parcel lines: trimming them at ROW, and loading 1 more layer…');
  });

  it('names a single other layer and counts several', () => {
    expect(loadingMessage([layer('boundary.geojson', 'DA boundary')])).toBe('Loading DA boundary…');
    expect(loadingMessage([layer('boundary.geojson', 'DA boundary'), layer('plat_row_edges.geojson', 'ROW')])).toBe('Loading 2 map layers…');
  });
});
