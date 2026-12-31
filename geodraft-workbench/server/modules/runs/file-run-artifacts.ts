import { createReadStream } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  GEOJSON, isRunId, type ArtifactMetadata, type RunArtifactStore, type RunDownload, type RunReportData,
} from './run-contracts.ts';

/**
 * The files of a run the workbench offers, in the order the layer list shows them. A layer is only listed when the
 * run wrote its file, so the plat layers appear only for a run that used a field scan.
 */
const files: Record<string, Omit<ArtifactMetadata, 'name'>> = {
  'parcel_original.geojson': { label: 'Original parcel lines - before ROW cleanup', type: GEOJSON },
  'parcels.geojson': { label: 'Parcel lines - after ROW cleanup', type: GEOJSON },
  'boundary.geojson': { label: 'DA boundary', type: GEOJSON },
  'roads.geojson': { label: 'Mapped roads', type: GEOJSON },
  'buildings.geojson': { label: 'Building footprints', type: GEOJSON },
  'road_nodes.geojson': { label: 'Road network nodes', type: GEOJSON },
  'intersections.geojson': { label: 'Intersection candidates', type: GEOJSON },
  'engineering_buildings.geojson': { label: 'Drafted buildings', type: GEOJSON },
  'building_service_candidates.geojson': { label: 'Candidate building connections', type: GEOJSON },
  'road_centerlines.geojson': { label: 'Road centerlines', type: GEOJSON },
  'road_left_edges.geojson': { label: 'Modeled left edges', type: GEOJSON },
  'road_right_edges.geojson': { label: 'Modeled right edges', type: GEOJSON },
  'observed_road_edges.geojson': { label: 'Observed road edges', type: GEOJSON },
  'road_junctions.geojson': { label: 'Junctions', type: GEOJSON },
  'road_surfaces.geojson': { label: 'Road surfaces', type: GEOJSON },
  'fiber_alignments.geojson': { label: 'Preliminary fiber alignments', type: GEOJSON },
  'road_crossings.geojson': { label: 'Proposed road crossings', type: GEOJSON },
  'plat_row_edges.geojson': { label: 'ROW from plat survey', type: GEOJSON },
  'plat_boc_edges.geojson': { label: 'BOC from plat survey', type: GEOJSON },
  'plat_eoc_edges.geojson': { label: 'EOP from plat survey', type: GEOJSON },
  'plat_field_points.geojson': { label: 'Plat field points', type: GEOJSON },
  'plat_boc_midpoints.geojson': { label: 'BOC midpoint references', type: GEOJSON },
  'plat_boc_centerlines.geojson': { label: 'BOC centerline', type: GEOJSON },
  'plat_corner_arcs.geojson': { label: 'BOC corner and road-end arcs', type: GEOJSON },
  'plat_arc_endpoints.geojson': { label: 'BOC arc endpoint points', type: GEOJSON },
  'plat_width_dimensions.geojson': { label: 'Plat width dimensions', type: GEOJSON },
  'drafting_points.geojson': { label: 'Drafting points', type: GEOJSON },
  'road_dimensions.geojson': { label: 'Road dimensions', type: GEOJSON },
  'review_curves.geojson': { label: 'Review curves', type: GEOJSON },
  'review_flags.geojson': { label: 'Review flags', type: GEOJSON },
  'da_drafting.dxf': { label: 'DXF drawing', type: 'application/dxf' },
  'cad_autocad.zip': { label: 'CAD package', type: 'application/zip' },
};

export class FileRunArtifacts implements RunArtifactStore {
  private readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  async catalog(id: string): Promise<ArtifactMetadata[] | null> {
    const folder = await this.directory(id);
    if (!folder || !await this.filePath(folder, 'boundary.geojson')) return null;

    const entries = await Promise.all(Object.entries(files).map(async ([name, metadata]) => {
      const available = await this.filePath(folder, name);
      const originalEvidence = name === 'parcel_original.geojson'
        && await this.filePath(folder, 'parcel_source.geojson');
      return available || originalEvidence ? { name, ...metadata } : null;
    }));
    return entries.filter(entry => entry !== null);
  }

  async findArtifact(id: string, name: string): Promise<RunDownload | null> {
    if (!Object.hasOwn(files, name)) return null;

    const folder = await this.directory(id);
    const path = folder && await this.filePath(folder, name);
    return path ? { name, ...files[name], open: () => createReadStream(path) } : null;
  }

  async readReport(id: string): Promise<RunReportData | null> {
    const folder = await this.directory(id);
    if (!folder) return null;
    // report.json and road_measurements.json are read here but never offered as downloads or listed in the layer catalog.
    const report = await this.readJson(folder, 'report.json');
    if (report === undefined) return null;
    const measurements = await this.readJson(folder, 'road_measurements.json');
    return { report, measurements: measurements ?? null };
  }

  private async readJson(folder: string, name: string): Promise<unknown | undefined> {
    const path = await this.filePath(folder, name);
    if (!path) return undefined;
    try {
      return JSON.parse(await readFile(path, 'utf-8'));
    } catch {
      return undefined;
    }
  }

  /** Every run folder there is, and when it was made. */
  async all(): Promise<{ id: string; createdAt: Date }[]> {
    const names = await readdir(this.root).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return Promise.all(names.filter(isRunId).map(async id => ({ id, createdAt: (await stat(resolve(this.root, id))).birthtime })));
  }

  private async directory(id: string) {
    if (!isRunId(id)) return null;
    try {
      const folder = resolve(await realpath(this.root), id);
      return await realpath(folder) === folder ? folder : null;
    } catch {
      return null;
    }
  }

  private async filePath(folder: string, name: string) {
    const path = resolve(folder, name);
    try {
      return await realpath(path) === path && (await stat(path)).isFile() ? path : null;
    } catch {
      return null;
    }
  }
}
