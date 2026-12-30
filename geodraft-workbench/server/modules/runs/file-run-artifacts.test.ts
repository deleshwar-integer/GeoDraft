import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileRunArtifacts } from './file-run-artifacts.ts';

const RUN_ID = 'c'.repeat(32);

let root: string;
let artifacts: FileRunArtifacts;

async function writeRun(names: string[]) {
  const folder = join(root, RUN_ID);
  await mkdir(folder, { recursive: true });
  for (const name of names) await writeFile(join(folder, name), '{"type":"FeatureCollection","features":[]}');
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'geodraft-runs-'));
  artifacts = new FileRunArtifacts(root);
});

afterEach(() => rm(root, { recursive: true, force: true }));

describe('FileRunArtifacts.catalog', () => {
  it('lists the layers the old test page showed, once the run wrote their files', async () => {
    await writeRun([
      'boundary.geojson', 'road_nodes.geojson', 'intersections.geojson', 'engineering_buildings.geojson',
      'building_service_candidates.geojson', 'fiber_alignments.geojson', 'road_crossings.geojson',
      'drafting_points.geojson', 'review_curves.geojson',
    ]);
    const labels = (await artifacts.catalog(RUN_ID))?.map(entry => entry.label);
    expect(labels).toEqual([
      'DA boundary', 'Road network nodes', 'Intersection candidates', 'Drafted buildings',
      'Candidate building connections', 'Preliminary fiber alignments', 'Proposed road crossings',
      'Drafting points', 'Review curves',
    ]);
  });

  it('lists the plat survey layers only for a run that has them', async () => {
    await writeRun(['boundary.geojson', 'road_centerlines.geojson']);
    expect((await artifacts.catalog(RUN_ID))?.some(entry => entry.name.startsWith('plat_'))).toBe(false);

    await writeRun(['plat_row_edges.geojson', 'plat_boc_centerlines.geojson', 'plat_width_dimensions.geojson']);
    const plat = (await artifacts.catalog(RUN_ID))?.filter(entry => entry.name.startsWith('plat_')).map(entry => entry.label);
    expect(plat).toEqual(['ROW from plat survey', 'BOC centerline', 'Plat width dimensions']);
  });

  it('keeps the downloads after the layers and ignores files it does not offer', async () => {
    await writeRun(['boundary.geojson', 'da_drafting.dxf', 'road_network.graphml', 'review_points.geojson', 'report.json']);
    expect((await artifacts.catalog(RUN_ID))?.map(entry => entry.name)).toEqual(['boundary.geojson', 'da_drafting.dxf']);
  });

  it('has no catalog for a run without a boundary', async () => {
    await writeRun(['road_nodes.geojson']);
    expect(await artifacts.catalog(RUN_ID)).toBeNull();
  });
});

describe('FileRunArtifacts.findArtifact', () => {
  it('serves a listed layer and refuses a file outside the list', async () => {
    await writeRun(['boundary.geojson', 'drafting_points.geojson', 'road_network.graphml']);
    expect((await artifacts.findArtifact(RUN_ID, 'drafting_points.geojson'))?.label).toBe('Drafting points');
    expect(await artifacts.findArtifact(RUN_ID, 'road_network.graphml')).toBeNull();
    expect(await artifacts.findArtifact(RUN_ID, '../boundary.geojson')).toBeNull();
  });
});


it('offers original parcel comparison for older runs with preserved source data', async () => {
  await writeRun(['boundary.geojson', 'parcel_source.geojson', 'parcels.geojson']);
  const entry = (await artifacts.catalog(RUN_ID))?.find(item => item.name === 'parcel_original.geojson');
  expect(entry?.label).toBe('Original parcel lines - before ROW cleanup');
});
