import { useCallback, useEffect, useRef, useState } from 'react';
import type { FeatureCollection } from 'geojson';
import { useCheckpoints } from '../../checkpoints';
import { basisOf, checkResult, collectionsFromDocument, useEditor, usePreview, useSaving } from '../../editor';
import { useRun } from '../../run';
import { draftedObjects, useSmartDrafting } from '../../smart-drafting';
import { exportManualDraft, type DraftFormat } from '../api/export-api';
import { leftOutNotes } from '../lib/left-out';
import { saveBlob } from '../lib/save-file';

export interface ExportMessage {
  text: string;
  tone: 'ok' | 'error';
}

/** Export the edited road lines as a CAD file from the engine, or as plain GeoJSON. */
export function useDraftExport() {
  const { drawingId, runId, catalog } = useRun();
  const { state, dispatch } = useEditor();
  const { enabled: drafting } = useSmartDrafting();
  const { preview } = usePreview(), { saveNow } = useSaving(), { reload } = useCheckpoints();
  const [exporting, setExporting] = useState(false);
  const [allLayers, setAllLayers] = useState(false);
  const [message, setMessage] = useState<ExportMessage | null>(null);
  const newest = useRef(state.doc);
  useEffect(() => { newest.current = state.doc; });
  const ready = !!runId && !preview && state.drawingId === drawingId && state.doc.layers.length > 0;

  const exportCad = useCallback(async (format: DraftFormat) => {
    if (!ready) return;
    setExporting(true);
    setMessage(null);
    const basis = basisOf(state.doc, 'export');
    // The server keeps the exported version as a checkpoint, and can only do so once it has it.
    saveNow();
    try {
      const { blob, filename } = await exportManualDraft(runId, drawingId, basis.revision, collectionsFromDocument(state.doc), format, drafting ? draftedObjects(state.doc) : [], allLayers);
      saveBlob(blob, filename);
      void reload();
      dispatch({ type: 'mark-exported', revision: basis.revision });
      const complete = checkResult(basis, newest.current).status === 'CURRENT';
      setMessage({ text: `Saved ${filename}.${complete ? '' : ' Edits you made during the export are not in it.'}`, tone: 'ok' });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : String(error), tone: 'error' });
    } finally {
      setExporting(false);
    }
  }, [ready, runId, drawingId, state.doc, dispatch, drafting, allLayers, saveNow, reload]);

  const exportGeoJson = useCallback(() => {
    if (!ready) return;
    const features = Object.entries(collectionsFromDocument(state.doc)).flatMap(([layer, collection]) =>
      collection.features.map(feature => ({ ...feature, properties: { ...feature.properties, layer } })));
    const document: FeatureCollection = { type: 'FeatureCollection', features };
    saveBlob(new Blob([JSON.stringify(document)], { type: 'application/geo+json' }), `edited_lines_${runId.slice(0, 8)}.geojson`);
    setMessage({ text: 'Saved the edited lines as GeoJSON.', tone: 'ok' });
  }, [ready, runId, state.doc]);

  const notes = ready && !allLayers ? leftOutNotes(state.doc, catalog.map(entry => entry.name)) : [];
  return { ready, exporting, message, notes, allLayers, setAllLayers, exportCad, exportGeoJson, dirty: state.dirty, previewing: !!preview };
}
