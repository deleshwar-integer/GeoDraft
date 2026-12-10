import type { Feature, FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import { nearbyFieldWidths } from './field-widths';

function point(lng: number, properties: Feature['properties']): Feature {
  return { type: 'Feature', geometry: { type: 'Point', coordinates: [lng, 42] }, properties };
}

describe('nearby GPKG field widths', () => {
  const survey: FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      point(-88, { feature: 'boc_midpoint', fid: 1, boc_width: 99 }),
      point(-87.9999, { fid: 2, road: 'Oak Knoll Rd', unit: 'us-ft', boc_width: 22, row_width: 60, eoc_width: null }),
      point(-87.9998, { fid: 3, unit: 'ft', boc_width: 40 }),
    ],
  };

  it('uses the nearest recorded station and preserves its survey units', () => {
    expect(nearbyFieldWidths(survey, [-88, 42])).toMatchObject({
      road: 'Oak Knoll Rd',
      unit: 'ftUS',
      widths: [{ edge: 'BOC', value: 22 }, { edge: 'ROW', value: 60 }],
    });
  });

  it('ignores measurements far from the current position', () => {
    expect(nearbyFieldWidths(survey, [-89, 42])).toBeNull();
  });
});
