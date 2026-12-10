import { describe, expect, it } from 'vitest';
import type { CrsPreview, CrsResult } from '../api/cad-api';
import { asDrawingUnit, crsLabel, describePreview, isDrawingUnit } from './cad-model';

const RESULT: CrsResult = {
  id: 'EPSG:3435', name: 'NAD83 / Illinois East (ftUS)', units: 'US survey foot', reference: 'NAD83',
  epsg: 3435, autocad_names: ['IL83-EF'], deprecated: false,
};

const PREVIEW: CrsPreview = {
  source_crs: 'EPSG:4326',
  boundary_input_crs: 'EPSG:4326',
  selection: 'automatic',
  selected: { id: 'EPSG:3435', name: 'NAD83 / Illinois East (ftUS)', units: 'US survey foot', authority: 'EPSG', epsg: 3435 },
  base_point: { label: 'BP-001', latitude: 42.43139715, longitude: -87.90616350, drawing_x: 1099572.761326, drawing_y: 2100088.734346 },
  drawing: { unit: 'US survey foot', insunits: 21, wcs_true_north_angle_deg_at_base: 90.288217 },
  warnings: ['The datum operation reports 4 m accuracy, above the proposed 0.10 m CAD alignment target.'],
};

describe('crsLabel', () => {
  it('joins what is known, leaving out what is blank', () => {
    expect(crsLabel(RESULT)).toBe('EPSG:3435 · IL83-EF · NAD83 / Illinois East (ftUS) · NAD83 · US survey foot');
    expect(crsLabel({ ...RESULT, autocad_names: [], reference: '', deprecated: true })).toBe('EPSG:3435 · NAD83 / Illinois East (ftUS) · US survey foot · Deprecated');
  });

  it('lists several AutoCAD names together', () => {
    expect(crsLabel({ ...RESULT, autocad_names: ['A', 'B'] })).toContain('· A, B ·');
  });
});

describe('drawing units', () => {
  it('knows the engine\'s names and falls back to automatic for any other', () => {
    expect(isDrawingUnit('US survey foot')).toBe(true);
    expect(isDrawingUnit('metre')).toBe(true);
    expect(isDrawingUnit('furlong')).toBe(false);
    expect(asDrawingUnit('foot')).toBe('foot');
    expect(asDrawingUnit('furlong')).toBe('auto');
    expect(asDrawingUnit('')).toBe('auto');
  });
});

describe('describePreview', () => {
  it('reads out the projection the way the engine\'s own page does', () => {
    expect(describePreview(PREVIEW)).toEqual([
      'Source EPSG:4326 · boundary input EPSG:4326',
      'GIS coordinate system EPSG:3435 · NAD83 / Illinois East (ftUS) (automatic) · grid unit US survey foot',
      'BP-001 · 42.43139715°, -87.90616350°',
      'WCS base point X 1099572.761326 · Y 2100088.734346',
      'Drawing unit US survey foot · INSUNITS 21',
      'True north 90.288217° counterclockwise from WCS +X',
      'The datum operation reports 4 m accuracy, above the proposed 0.10 m CAD alignment target.',
    ]);
  });

  it('marks a chosen system as not automatic, and a base point taken from the boundary', () => {
    const lines = describePreview({ ...PREVIEW, selection: 'manual', base_point: { ...PREVIEW.base_point, origin: 'boundary_reference' }, warnings: [] });
    expect(lines[1]).not.toContain('(automatic)');
    expect(lines[2]).toMatch(/ · derived from boundary$/);
    expect(lines).toHaveLength(6);
  });

  it('shows just the name for a system without an authority code', () => {
    const lines = describePreview({ ...PREVIEW, selected: { id: 'custom', name: 'Local grid', units: 'metre' } });
    expect(lines[1]).toBe('GIS coordinate system Local grid (automatic) · grid unit metre');
  });
});
