import { Button, CheckboxField, Hint, Notice, SectionLabel, Spinner } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { useDraftExport } from '../../hooks/useDraftExport';

/** Sidebar content for the Export tab. */
export function ExportPanel() {
  const { downloads } = useRun();
  const { ready, exporting, message, notes, dirty, previewing, allLayers, setAllLayers, exportCad, exportGeoJson } = useDraftExport();

  return <div className="grid gap-4">
    <section className="grid gap-3">
      <SectionLabel>3. Export the edited draft to CAD</SectionLabel>
      <p className="text-sm text-muted">
        The drawing has parcels with their house numbers, the DA boundary, and ROW, BOC and EOP lines with their
        measurements, where the run has them. It also has lines and dimensions you drew. Generated curves and everything
        else are left out.
      </p>
      <CheckboxField checked={allLayers} onCheckedChange={setAllLayers} disabled={exporting}>Include all other layers</CheckboxField>
      {previewing && <Notice>You are looking at a checkpoint. Go back to the drawing to export it, or restore the checkpoint first.</Notice>}
      {notes.map(note => <Notice key={note} tone="warn">{note}</Notice>)}
      <Hint content="DXF, georeference report and AutoCAD setup notes in one package." className="flex">
        <Button disabled={!ready || exporting} onClick={() => void exportCad('zip')}>
          {exporting && <Spinner label="Exporting" />}
          Export CAD package (.zip)
        </Button>
      </Hint>
      <div className="grid grid-cols-2 gap-1.5">
        <Button variant="secondary" disabled={!ready || exporting} onClick={() => void exportCad('dxf')}>DXF only</Button>
        <Button variant="secondary" disabled={!ready} onClick={exportGeoJson}>Edited GeoJSON</Button>
      </div>
      {ready && dirty && <Notice tone="warn">You have edits that are not exported yet.</Notice>}
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {allLayers && <Notice>
        Road surfaces, junctions, road dimensions and drafting points are still left out, because they are calculated
        from the original edges. The package lists what was left out.
      </Notice>}
    </section>

    <section className="grid gap-2 border-t border-edge pt-4">
      <SectionLabel>Original engine outputs</SectionLabel>
      <p className="text-sm text-muted">Every layer as extracted, with the generated curves and without your edits.</p>
      {downloads.length === 0
        ? <p className="text-sm text-muted">Downloads appear once a run is open.</p>
        : downloads.map(entry => <a key={entry.name} href={entry.url} className="text-sm text-accent hover:underline">
          Download {entry.label}
        </a>)}
    </section>
  </div>;
}
