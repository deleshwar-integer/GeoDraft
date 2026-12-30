import { describe, expect, it } from 'vitest';
import type { DraftDocument, DraftLine, DraftingObject } from '../../../../shared/draft/draft-document';
import { leftOutNotes } from './left-out';

const SURVEY = ['boundary.geojson', 'plat_row_edges.geojson', 'plat_boc_edges.geojson'];
const line = (id: string, layer: DraftLine['layer'], more: Partial<DraftLine> = {}): DraftLine =>
  ({ id, layer, points: [[0, 0], [1, 1]], properties: {}, manual: false, ...more });
const building = (id: string, removed = false): DraftingObject =>
  ({ id, layer: 'engineering_buildings', points: [], properties: {}, ...(removed && { removed }) });
const doc = (lines: DraftLine[], drafting: DraftingObject[] = []): DraftDocument => ({
  lines: Object.fromEntries(lines.map(item => [item.id, item])), order: lines.map(item => item.id), layers: [], nextId: 1,
  drafting: Object.fromEntries(drafting.map(item => [item.id, item])),
});

describe('leftOutNotes', () => {
  it('is silent when every edit is on a layer the export keeps', () => {
    const edits = [line('a', 'plat_boc_edges', { version: 3 }), line('b', 'observed_road_edges', { manual: true }), line('c', 'road_left_edges'), line('d', 'plat_boc_centerlines', { version: 3 })];
    expect(leftOutNotes(doc(edits), SURVEY)).toEqual([]);
  });

  it('counts edited modeled edges and buildings, but not removed ones', () => {
    const edits = [line('a', 'road_left_edges', { version: 2 }), line('b', 'road_left_edges', { manual: true })];
    expect(leftOutNotes(doc(edits, [building('engineering_buildings:1'), building('engineering_buildings:2', true)]), SURVEY))
      .toEqual(['3 of your edits are on layers this export leaves out: modeled left edges, buildings.']);
  });

  it('says when the run has no ROW or BOC, unless some were drawn', () => {
    expect(leftOutNotes(doc([]), ['boundary.geojson'])).toEqual([expect.stringContaining('no ROW or BOC lines')]);
    expect(leftOutNotes(doc([line('a', 'plat_row_edges', { manual: true })]), ['boundary.geojson'])).toEqual([]);
  });
});
