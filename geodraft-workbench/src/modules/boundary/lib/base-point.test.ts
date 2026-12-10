import { describe, expect, it } from 'vitest';
import { baseInputOf, EMPTY_BASE, parseBasePoint } from './base-point';

describe('parseBasePoint', () => {
  it('treats two blank fields as no base point', () => {
    expect(parseBasePoint(EMPTY_BASE)).toEqual({ point: null, error: '' });
    expect(parseBasePoint({ lon: '  ', lat: '' })).toEqual({ point: null, error: '' });
  });

  it('reads longitude then latitude', () => {
    expect(parseBasePoint({ lon: '-87.9020167', lat: ' 42.4264497 ' })).toEqual({ point: [-87.9020167, 42.4264497], error: '' });
    expect(parseBasePoint({ lon: '+77', lat: '.5' }).point).toEqual([77, 0.5]);
  });

  it('reports a half-filled pair instead of dropping it', () => {
    expect(parseBasePoint({ lon: '77.2', lat: '' }).error).not.toBe('');
    expect(parseBasePoint({ lon: '', lat: '28.6' }).point).toBeNull();
  });

  it('rejects text, partial input and out-of-range values', () => {
    for (const [lon, lat] of [['abc', '10'], ['-', '10'], ['0x10', '10'], ['Infinity', '10'], ['181', '10'], ['10', '90'], ['10', '-90.5'], ['1e2', '10']]) {
      expect(parseBasePoint({ lon, lat }).point, `${lon}, ${lat}`).toBeNull();
      expect(parseBasePoint({ lon, lat }).error, `${lon}, ${lat}`).not.toBe('');
    }
  });

  it('accepts the longitude limits and a latitude just inside the poles', () => {
    expect(parseBasePoint({ lon: '-180', lat: '89.99999999' }).point).toEqual([-180, 89.99999999]);
    expect(parseBasePoint({ lon: '180', lat: '-89.5' }).point).toEqual([180, -89.5]);
  });
});

describe('baseInputOf', () => {
  it('fills both fields to eight places, or clears them', () => {
    expect(baseInputOf([77.217, 28.632])).toEqual({ lon: '77.21700000', lat: '28.63200000' });
    expect(baseInputOf(null)).toEqual(EMPTY_BASE);
  });

  it('round-trips through the parser', () => {
    const point: [number, number] = [-87.90201667, 42.42644975];
    expect(parseBasePoint(baseInputOf(point)).point).toEqual(point);
  });
});
