import type { DraftDocument } from '../../../../shared/draft/draft-document';

/**
 * Edited layers the standard export leaves out. The engine decides what it holds: DEFAULT_LAYERS in
 * automation_tool/engine/cad/layer_export.py. Centrelines are left out too, but they move with every road edit, so
 * naming them would warn about nothing the engineer drew.
 */
const LEFT_OUT: Record<string, string> = {
  road_left_edges: 'modeled left edges',
  road_right_edges: 'modeled right edges',
  engineering_buildings: 'buildings',
};

/** What to tell the engineer before a standard export: work of theirs, or ROW and BOC, that the file will not have. */
export function leftOutNotes(doc: DraftDocument, runFiles: readonly string[]): string[] {
  const notes: string[] = [];
  const survey = ['plat_row_edges', 'plat_boc_edges'].some(layer =>
    runFiles.includes(`${layer}.geojson`) || Object.values(doc.lines).some(line => line.layer === layer));
  if (!survey) notes.push('This run has no ROW or BOC lines, because it was extracted without a field survey.');

  const edited = [
    ...Object.values(doc.lines).filter(line => line.manual || line.version !== undefined),
    ...Object.values(doc.drafting ?? {}).filter(item => !item.removed),
  ].filter(item => Object.hasOwn(LEFT_OUT, item.layer));
  if (edited.length) {
    const names = [...new Set(edited.map(item => LEFT_OUT[item.layer]))].join(', ');
    notes.push(`${edited.length} of your edits ${edited.length === 1 ? 'is' : 'are'} on layers this export leaves out: ${names}.`);
  }
  return notes;
}
