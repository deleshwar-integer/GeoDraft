import type { EditorDocument } from './types';

/** What a drawing looks like, for comparing in tests. Leaves out the revision numbers and vertex names, which undo does not turn back. */
export function drawing({ lines, order, drafting }: EditorDocument) {
  return {
    lines: order.map(id => {
      const { version: _version, vertexIds: _vertexIds, ...line } = lines[id];
      return line;
    }),
    drafting: drafting ?? {},
  };
}
