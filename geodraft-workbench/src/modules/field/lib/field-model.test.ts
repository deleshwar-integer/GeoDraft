import type { Feature, FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import { buildLocations, coverageSummary, drawingUnitOf, formatElapsed, locationOptionLabel, stageLabel } from './field-model';

const point = (fid: number, road: string | null, lng: number, lat: number): Feature => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [lng, lat] }, properties: { fid, road, unit: 'ft' },
});
const line = (road: string, fids: number[], coordinates: number[][]): Feature => ({
  type: 'Feature', geometry: { type: 'LineString', coordinates }, properties: { road, field_fids: fids, feature: 'ROW', status: 'auto_preview' },
});
const collection = (features: Feature[]): FeatureCollection => ({ type: 'FeatureCollection', features });

describe('buildLocations', () => {
  it('is empty when the scan has no field points', () => {
    expect(buildLocations(collection([]))).toEqual([]);
    expect(buildLocations(collection([line('A', [1], [[0, 0], [1, 1]])]))).toEqual([]);
  });

  it('offers the whole upload first, then one location per road sorted by name', () => {
    const scan = collection([point(1, 'Oak Road', -88, 42), point(2, 'Elm Lane', -88.01, 42.01), point(3, 'oak road', -88.001, 42.001)]);
    const locations = buildLocations(scan);
    expect(locations.map(item => item.label)).toEqual(['Entire upload', 'Elm Lane', 'Oak Road']);
    expect(locations.map(item => item.ids)).toEqual([[1, 2, 3], [2], [1, 3]]);
  });

  it('names a point after the road line drawn for it, and groups road names case-insensitively', () => {
    const scan = collection([point(1, 'oak rd', -88, 42), point(2, 'OAK ROAD', -88.001, 42), line('Oak Road', [1, 2], [[-88, 42], [-88.001, 42]])]);
    const roads = buildLocations(scan).slice(1);
    expect(roads).toHaveLength(1);
    expect(roads[0]).toMatchObject({ label: 'Oak Road', ids: [1, 2] });
  });

  it('skips points with no road name but keeps them in the whole upload', () => {
    const locations = buildLocations(collection([point(1, null, -88, 42), point(2, '  ', -88, 42)]));
    expect(locations.map(item => item.label)).toEqual(['Entire upload']);
    expect(locations[0].ids).toEqual([1, 2]);
  });

  it('ignores points without an integer fid, such as BOC midpoints', () => {
    const midpoint: Feature = { type: 'Feature', geometry: { type: 'Point', coordinates: [-88, 42] }, properties: { feature: 'boc_midpoint', field_fid: 1, road: 'Oak Road' } };
    expect(buildLocations(collection([point(1, 'Oak Road', -88, 42), midpoint]))[0].ids).toEqual([1]);
  });

  it('proposes a closed-ready rectangle that covers the points and their lines, with a margin', () => {
    const scan = collection([point(1, 'Oak Road', -88, 42), line('Oak Road', [1], [[-88.01, 42], [-87.99, 42.002]])]);
    const { ring, anchor } = buildLocations(scan)[1];
    expect(ring).toHaveLength(4);
    const xs = ring.map(([x]) => x), ys = ring.map(([, y]) => y);
    expect(Math.min(...xs)).toBeLessThan(-88.01);
    expect(Math.max(...xs)).toBeGreaterThan(-87.99);
    expect(Math.min(...ys)).toBeLessThan(42);
    expect(Math.max(...ys)).toBeGreaterThan(42.002);
    expect(anchor).toEqual([-88, 42]);
  });

  it('puts the base point on the field point nearest the middle', () => {
    const scan = collection([point(1, 'A', -88.0, 42.0), point(2, 'A', -88.002, 42.0), point(3, 'A', -88.01, 42.0)]);
    expect(buildLocations(scan)[0].anchor).toEqual([-88.002, 42]);
  });

  it('keeps the rectangle inside the world', () => {
    const { ring } = buildLocations(collection([point(1, 'A', 179.9999, 89.9995)]))[0];
    for (const [x, y] of ring) {
      expect(Math.abs(x)).toBeLessThanOrEqual(180);
      expect(Math.abs(y)).toBeLessThan(90);
    }
  });
});

describe('locationOptionLabel', () => {
  it('shows the name, the point count and the base point as latitude, longitude', () => {
    const [all, oak] = buildLocations(collection([point(1, 'Oak Road', -88, 42), point(2, 'Oak Road', -88, 42.0001)]));
    expect(locationOptionLabel(all)).toMatch(/^Entire upload \| 2 points \| 42\.\d{6}, -88\.000000$/);
    expect(locationOptionLabel({ ...oak, ids: [1] })).toContain('1 point |');
  });
});

describe('coverageSummary', () => {
  it('reports the ROW coverage and the recorded BOC and EOC widths', () => {
    const text = coverageSummary(26, { covered: 24, roads: 10, layers: { BOC: { available: 20, covered: 18 }, EOC: { available: 0, covered: 0 } } });
    expect(text).toBe('ROW preview covers 24 of 26 field points across 10 roads. BOC preview covers 18 of 20 recorded widths. '
      + 'EOC width unavailable in this GeoPackage. Dashed lines are estimates.');
  });

  it('copes with a preview that lists no layers', () => {
    expect(coverageSummary(3, { covered: 3, roads: 1 })).toBe('ROW preview covers 3 of 3 field points across 1 roads. Dashed lines are estimates.');
  });
});

describe('units and stages', () => {
  it('maps a field unit to the engine drawing unit', () => {
    expect(drawingUnitOf('ft')).toBe('foot');
    expect(drawingUnitOf('us-ft')).toBe('US survey foot');
    expect(drawingUnitOf('m')).toBe('metre');
  });

  it('labels known stages and falls back for new ones', () => {
    expect(stageLabel('reading_field')).toBe('Reading GeoPackage measurements');
    expect(stageLabel('something_new')).toBe('Processing');
  });

  it('formats elapsed seconds as minutes and seconds', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(75)).toBe('1:15');
    expect(formatElapsed(9.9)).toBe('0:09');
  });
});
