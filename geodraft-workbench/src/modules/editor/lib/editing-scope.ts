import { culDeSacOwners } from './cul-de-sac';
import type { EditorDocument } from './types';

/**
 * The part of the drawing that editing these lines can change: the lines themselves and the lines a cul-de-sac joins
 * to them. A drag previews on this small document, so its cost does not grow with the drawing.
 */
export function editingScope(doc: EditorDocument, ids: Iterable<string>): EditorDocument {
  const owners = culDeSacOwners(doc);
  const scope = new Set(ids);
  for (const id of [...scope]) {
    for (const owner of owners.get(id) ?? []) {
      scope.add(owner);
      const members = doc.lines[owner].properties.source_line_ids;
      if (Array.isArray(members)) for (const member of members) if (typeof member === 'string') scope.add(member);
    }
  }
  const order = [...scope].filter(id => id in doc.lines);
  return { ...doc, order, lines: Object.fromEntries(order.map(id => [id, doc.lines[id]])) };
}
