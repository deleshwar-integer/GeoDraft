import { Button, Hint, Notice, SectionLabel, Spinner } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { useDraftExport } from '../../hooks/useDraftExport';

/** Sidebar content for the Export tab. */
export function ExportPanel() {
  const { downloads } = useRun();
  const { ready, exporting, message, dirty, exportCad, exportGeoJson } = useDraftExport();

  return <div className="grid gap-4">
    <section className="grid gap-3">
      <SectionLabel>3. Export the edited draft to CAD</SectionLabel>
      <p className="text-sm text-muted">
        The engine writes the drawing with your edited road lines, in the run&apos;s coordinate system and units.
      </p>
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
      <Notice>
        Road surfaces, junctions, dimensions and drafting points are calculated from the original edges, so the
        edited draft leaves them out. The package lists what was left out.
      </Notice>
    </section>

    <section className="grid gap-2 border-t border-edge pt-4">
      <SectionLabel>Original engine outputs</SectionLabel>
      {downloads.length === 0
        ? <p className="text-sm text-muted">Downloads appear once a run is open.</p>
        : downloads.map(entry => <a key={entry.name} href={entry.url} className="text-sm text-accent hover:underline">
          Download {entry.label}
        </a>)}
    </section>
  </div>;
}
