import type { LatLngBounds } from 'leaflet';
import { describe, expect, it } from 'vitest';
import { viewportParams } from './google-viewport';

const bounds = (north: number, south: number, east: number, west: number) =>
  ({ getNorth: () => north, getSouth: () => south, getEast: () => east, getWest: () => west }) as LatLngBounds;

describe('viewportParams', () => {
  it('describes the visible map with plain decimals the API accepts', () => {
    const params = viewportParams(bounds(42.43196801000001, 42.4308813, -87.90524937, -87.90898886), 18);
    expect(Object.fromEntries(params)).toEqual({
      zoom: '18', north: '42.431968', south: '42.430881', east: '-87.905249', west: '-87.908989',
    });
  });

  it('never writes an exponent, however small the number', () => {
    expect(viewportParams(bounds(0.0000001, -0.0000001, 0, 0), 5).get('north')).toBe('0.000000');
  });

  it('rounds the zoom to a whole number Google serves', () => {
    expect(viewportParams(bounds(1, 0, 1, 0), 17.6).get('zoom')).toBe('18');
    expect(viewportParams(bounds(1, 0, 1, 0), 21).get('zoom')).toBe('20');
    expect(viewportParams(bounds(1, 0, 1, 0), -1).get('zoom')).toBe('0');
  });

  it('keeps edges that pan past the date line or the poles inside the valid range', () => {
    const params = viewportParams(bounds(91.2, 40, 190, -200), 3);
    expect(params.get('north')).toBe('90.000000');
    expect(params.get('east')).toBe('180.000000');
    expect(params.get('west')).toBe('-180.000000');
  });
});
