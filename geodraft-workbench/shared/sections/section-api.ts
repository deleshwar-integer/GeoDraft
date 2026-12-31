// What the browser and the server say to each other about sections: /api/drawings/:id/sections.
import type { LngLat } from '../../src/shared/types/geo.ts';

export const SECTION_STATUSES = ['not-started', 'in-progress', 'in-review', 'done'] as const;
export type SectionStatus = typeof SECTION_STATUSES[number];

/** One or more outlines that do not overlap. An outline's last point joins its first and does not repeat it. */
export type SectionArea = LngLat[][];

/** What an engineer can change about a section. */
export interface SectionFields {
  name: string;
  area: SectionArea;
  /** #rrggbb */
  color: string;
  status: SectionStatus;
  /** The id of a person in the project, or null. */
  responsible: string | null;
  notes: string;
}

/** A part of the drawing's area that is worked on by itself. */
export interface Section extends Omit<SectionFields, 'responsible'> {
  id: string;
  /** Its place in the list. */
  number: number;
  responsible: { id: string; name: string } | null;
}

/** Changes that belong together, such as the two halves of a split. All of them are made or none. The reply is the new list. */
export interface SectionChanges {
  add?: (Pick<SectionFields, 'name' | 'area' | 'color'> & Partial<SectionFields>)[];
  change?: ({ id: string } & Partial<SectionFields>)[];
  remove?: string[];
}

export const SECTION_LIMITS = { name: 80, notes: 4000, sections: 100, points: 5000 } as const;
