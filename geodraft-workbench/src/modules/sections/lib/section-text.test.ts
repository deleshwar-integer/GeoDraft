import type { FeatureCollection } from 'geojson';
import { describe, expect, it } from 'vitest';
import type { DraftingObject } from '../../../../shared/draft/draft-document';
import { projectArea } from './project-area';
import { nextSections, SECTION_COLORS } from './section-text';

describe('nextSections', () => {
  it('goes on after the highest number, with colours that are free', () => {
    expect(nextSections([{ name: 'Section 3', color: SECTION_COLORS[0].color }, { name: 'North', color: SECTION_COLORS[2].color }], 2))
      .toEqual([{ name: 'Section 4', color: SECTION_COLORS[1].color }, { name: 'Section 5', color: SECTION_COLORS[3].color }]);
  });
  it('uses colours again when there are more sections than colours', () => {
    expect(nextSections([], 9).map(section => section.color).filter(color => color === SECTION_COLORS[0].color)).toHaveLength(2);
  });
});

describe('projectArea', () => {
  const ring = [[0, 0], [1, 0], [1, 1], [0, 0]], other = [[5, 5], [6, 5], [6, 6], [5, 5]], hole = [[0.5, 0.1], [0.6, 0.1], [0.6, 0.2], [0.5, 0.1]];
  const boundary: FeatureCollection = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: [[ring, hole], [other]] } }] };
  it('takes the outer outlines', () => {
    expect(projectArea(boundary)).toEqual([ring, other]);
    expect(projectArea(undefined)).toBeNull();
  });
  it('uses an outline that was edited', () => {
    const edited: DraftingObject = { id: 'boundary:2', layer: 'boundary', points: [[5, 5], [7, 5], [7, 7], [5, 5]], properties: {} };
    expect(projectArea(boundary, { 'boundary:2': edited })).toEqual([ring, edited.points]);
  });
});
