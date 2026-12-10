import { describe, expect, it } from 'vitest';
import { buildReportView, filterRoads, humanize, statusTone } from './report-model';

const report = {
  status: 'success',
  timestamp: '2026-12-08T16:28:28.928068+00:00',
  metric_crs: 'EPSG:32643',
  network_status: 'incomplete',
  warnings: ['Query timed out.', 42, 'Bounding-box extract.'],
  road_feature_count: 140,
  building_feature_count: 44,
  mapped_road_line_length_km: 6.872959,
  boundary_area_km2: 0.130046,
  engineering_review_flag_count: 142,
  source_coverage: { osm_roads_and_buildings: 'potentially_incomplete', overture_buildings: 'disabled', unknown_source: 'retrieved' },
  cad_validation: {
    numerical_transformation: { status: 'passed' },
    autocad_geolocation: { status: 'pending_application_test' },
    source_data_accuracy: { status: 'not_measured' },
  },
};

const measurements = {
  roads: {
    'way/1': { road_id: 'way/1', name: 'Inner Circle', highway: 'tertiary', centerline_length: { m: 146.786 }, width_m: null, confidence: 'unverified', requires_verification: true },
    'way/2': { road_id: 'way/2', highway: 'residential', centerline_length: { m: 80 }, width_m: 6.5, confidence: 'high', requires_verification: false },
    broken: 'not an object',
  },
  totals: { building_footprint_area: { m2: 31944.18 } },
  review_flags: [
    { road_id: 'way/1', flag: 'width_missing', detail: 'Verify physical edges independently.' },
    { road_id: 'way/2', flag: 'width_missing', detail: 'ignored, first detail wins' },
    { road_id: '', flag: 'telecom_inputs_missing_or_unverified', detail: 'Add telecom inputs.' },
  ],
};

describe('buildReportView', () => {
  const view = buildReportView({ report, measurements });

  it('reads the headline fields', () => {
    expect(view.status).toBe('success');
    expect(view.metricCrs).toBe('EPSG:32643');
    expect(view.networkStatus).toBe('incomplete');
    expect(view.timestamp).toBe('2026-12-08T16:28:28.928068+00:00');
  });

  it('keeps only string warnings', () => {
    expect(view.warnings).toEqual(['Query timed out.', 'Bounding-box extract.']);
  });

  it('formats the stat cards', () => {
    const byId = Object.fromEntries(view.stats.map(stat => [stat.id, stat]));
    expect(byId.roads.value).toBe('140');
    expect(byId.length).toMatchObject({ value: '6.87', unit: 'km' });
    expect(byId.area).toMatchObject({ value: '0.130', unit: 'km²' });
    expect(byId.footprint).toMatchObject({ value: '31,944', unit: 'm²' });
    expect(byId.flags.value).toBe('142');
  });

  it('lists known coverage sources and CAD checks, skipping unknown ones', () => {
    expect(view.coverage).toEqual([
      { label: 'OpenStreetMap roads and buildings', status: 'potentially_incomplete' },
      { label: 'Overture buildings', status: 'disabled' },
    ]);
    expect(view.validation.map(row => row.status)).toEqual(['passed', 'pending_application_test', 'not_measured']);
  });

  it('skips malformed roads and names unnamed ones', () => {
    expect(view.roads).toHaveLength(2);
    expect(view.roads[0]).toMatchObject({ id: 'way/1', lengthM: 146.786, widthM: null, needsVerification: true });
    expect(view.roads[1]).toMatchObject({ name: 'Unnamed road', widthM: 6.5, needsVerification: false });
  });

  it('groups flags by kind, most common first', () => {
    expect(view.flagCount).toBe(3);
    expect(view.flagGroups).toEqual([
      { flag: 'width_missing', count: 2, detail: 'Verify physical edges independently.' },
      { flag: 'telecom_inputs_missing_or_unverified', count: 1, detail: 'Add telecom inputs.' },
    ]);
  });

  it('survives a report with nothing in it', () => {
    const empty = buildReportView({ report: null, measurements: null });
    expect(empty.status).toBe('unknown');
    expect(empty.roads).toEqual([]);
    expect(empty.flagGroups).toEqual([]);
    expect(empty.stats.every(stat => stat.value === '—')).toBe(true);
  });

  it('falls back to counting flags when the report has no flag count', () => {
    const { engineering_review_flag_count: _omitted, ...rest } = report;
    const flags = buildReportView({ report: rest, measurements }).stats.find(stat => stat.id === 'flags');
    expect(flags?.value).toBe('3');
  });
});

describe('statusTone and humanize', () => {
  it('maps engine codes to badge tones', () => {
    expect(statusTone('passed')).toBe('success');
    expect(statusTone('pending_application_test')).toBe('warning');
    expect(statusTone('failed')).toBe('error');
    expect(statusTone('something_new')).toBe('neutral');
  });

  it('turns codes into sentences', () => {
    expect(humanize('missing_roads_or_unconfirmed_coverage')).toBe('Missing roads or unconfirmed coverage');
  });
});

describe('filterRoads', () => {
  const { roads } = buildReportView({ report, measurements });

  it('keeps every road for an empty query', () => {
    expect(filterRoads(roads, '  ')).toHaveLength(2);
  });

  it('matches name, id or highway class case-insensitively', () => {
    expect(filterRoads(roads, 'inner').map(road => road.id)).toEqual(['way/1']);
    expect(filterRoads(roads, 'WAY/2').map(road => road.id)).toEqual(['way/2']);
    expect(filterRoads(roads, 'resident').map(road => road.id)).toEqual(['way/2']);
    expect(filterRoads(roads, 'nothing')).toEqual([]);
  });
});
