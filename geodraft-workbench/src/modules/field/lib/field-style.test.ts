import type { Feature } from 'geojson';
import { describe, expect, it } from 'vitest';
import { fieldColor, fieldLineStyle, fieldTooltip } from './field-style';

const line = (properties: Record<string, unknown>): Feature => ({
  type: 'Feature', geometry: { type: 'LineString', coordinates: [[0, 0], [1, 1]] }, properties,
});
const point = (properties: Record<string, unknown>): Feature => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [-87.9020167, 42.4264497] }, properties,
});

describe('fieldColor', () => {
  it('colours each edge kind and leaves survey points blue', () => {
    expect(fieldColor(line({ feature: 'ROW' }))).toBe('#b64b17');
    expect(fieldColor(line({ feature: 'BOC' }))).toBe('#007d91');
    expect(fieldColor(point({ fid: 1 }))).toBe('#175b96');
    expect(fieldColor(line({ feature: 'unheard-of' }))).toBe('#175b96');
  });
});

describe('fieldLineStyle', () => {
  it('draws estimated ROW and BOC with the same thin dashed stroke', () => {
    expect(fieldLineStyle(line({ feature: 'ROW', status: 'auto_preview' }))).toMatchObject({ weight: 1.5, dashArray: '7 5' });
    expect(fieldLineStyle(line({ feature: 'BOC', status: 'auto_preview' }))).toMatchObject({ weight: 1.5, dashArray: '7 5' });
  });

  it('draws anything else solid', () => {
    expect(fieldLineStyle(line({ feature: 'ROW', status: 'draft' }))).toMatchObject({ weight: 1.5, dashArray: undefined });
  });
});

describe('fieldTooltip', () => {
  it('describes an estimated edge with its length', () => {
    expect(fieldTooltip(line({ road: 'West Elm Lane', feature: 'ROW', status: 'auto_preview', length: 404.6043, unit: 'us-ft' })))
      .toBe('West Elm Lane | Estimated ROW from field width and mapped alignment | Length 404.60 us-ft');
  });

  it('describes a field point with its position and widths', () => {
    expect(fieldTooltip(point({ fid: 7, road: 'Oak Road', row_width: 60, boc_width: 22, unit: 'ft' })))
      .toBe('Oak Road | Field point 7 | Lat 42.42644970, Lon -87.90201670 | ROW 60 ft | BOC 22 ft');
  });

  it('leaves out what is missing', () => {
    expect(fieldTooltip(point({ fid: 1, road: null, row_width: null }))).toBe('Field point 1 | Lat 42.42644970, Lon -87.90201670');
    expect(fieldTooltip({ type: 'Feature', geometry: null as never, properties: null })).toBe('');
  });

  it('returns markup as plain text, to be shown as text', () => {
    expect(fieldTooltip(point({ fid: 1, road: '<img src=x onerror=alert(1)>' }))).toContain('<img src=x onerror=alert(1)>');
  });
});
