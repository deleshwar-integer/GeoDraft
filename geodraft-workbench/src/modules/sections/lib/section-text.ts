import type { Section, SectionStatus } from '../../../../shared/sections/section-api';

export const STATUS_TEXT: Record<SectionStatus, string> = { 'not-started': 'Not started', 'in-progress': 'In progress', 'in-review': 'In review', done: 'Done' };

/** Readable on the street map, on satellite images and on the dark CAD map. */
export const SECTION_COLORS = [
  { color: '#2563eb', name: 'Blue' }, { color: '#dc2626', name: 'Red' }, { color: '#16a34a', name: 'Green' }, { color: '#d97706', name: 'Orange' },
  { color: '#9333ea', name: 'Purple' }, { color: '#0891b2', name: 'Turquoise' }, { color: '#db2777', name: 'Pink' }, { color: '#65a30d', name: 'Lime' },
] as const;

/** Names and colours for new sections: the next free number, and colours that are not in use as long as there are any. */
export function nextSections(sections: readonly Pick<Section, 'name' | 'color'>[], count: number): { name: string; color: string }[] {
  const highest = Math.max(0, ...sections.map(({ name }) => Number(/^Section (\d{1,6})$/.exec(name)?.[1] ?? 0)));
  const free = SECTION_COLORS.filter(({ color }) => !sections.some(section => section.color === color));
  return Array.from({ length: count }, (_, i) => ({
    name: `Section ${highest + i + 1}`,
    color: (free[i] ?? SECTION_COLORS[(sections.length + i) % SECTION_COLORS.length]).color,
  }));
}
