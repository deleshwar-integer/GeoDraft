/** The floating cards on the map's top-right corner. At most one is open at a time. */
export type MapCardId = 'sections' | 'notes' | 'references' | 'layers' | 'options';

/** The card open after card `id` asks to open or close. Opening one replaces whichever was open;
 *  a card closing leaves a different, already-open card alone. */
export function nextOpenCard(current: MapCardId | null, id: MapCardId, open: boolean): MapCardId | null {
  if (open) return id;
  return current === id ? null : current;
}
