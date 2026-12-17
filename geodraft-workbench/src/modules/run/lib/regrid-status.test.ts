import { describe, expect, it } from 'vitest';
import { regridStatus } from './regrid-status';

describe('saved run Regrid results', () => {
  it('explains empty results and trial coverage', () => {
    const text = regridStatus({ regrid: { status: 'empty', parcel_count: 0 } });
    expect(text).toContain('0 parcels');
    expect(text).toContain('trial access');
  });
  it('distinguishes disabled from empty', () => {
    expect(regridStatus({ regrid: { status: 'disabled' } })).toContain('not requested');
  });
  it('shows loaded parcels and the layer name', () => {
    expect(regridStatus({ regrid: { status: 'success', parcel_count: 12 } })).toContain('12 parcels loaded');
    expect(regridStatus({ regrid: { status: 'success', parcel_count: 12 } })).toContain('Layers');
  });
  it('does not claim complete coverage at the record cap', () => {
    expect(regridStatus({ regrid: { status: 'possibly_truncated', parcel_count: 100 } })).toContain('incomplete');
  });
  it('shows acquisition errors', () => {
    expect(regridStatus({ regrid: { status: 'unavailable', error: 'HTTP 403' } })).toContain('HTTP 403');
  });
  it('supports older reports without Regrid', () => {
    expect(regridStatus({})).toBe('');
    expect(regridStatus(null)).toBe('');
  });
});


describe('public parcel results', () => {
  it('shows the source and count', () => {
    expect(regridStatus({ parcels: { status: 'success', parcel_count: 12, sources: [{ source: 'State GIS', status: 'success', parcel_count: 12 }] } })).toContain('12 parcel outlines loaded from State GIS');
  });
  it('names unresolved counties', () => {
    const text = regridStatus({ parcels: { status: 'partial', parcel_count: 10, counties: [{ geoid: '00001', name: 'Example County', status: 'unsupported' }] } });
    expect(text).toContain('incomplete');
    expect(text).toContain('Example County');
  });
  it('explains an unsupported area', () => {
    expect(regridStatus({ parcels: { status: 'unsupported', parcel_count: 0 } })).toContain('upload parcel GeoJSON');
  });
});
