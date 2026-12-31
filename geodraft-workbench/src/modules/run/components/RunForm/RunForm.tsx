import { useEffect, useState } from 'react';
import { Button, CheckboxField, Field, Hint, Notice, SelectField, Spinner } from '../../../../shared/ui';
import { useBoundary } from '../../../boundary';
import { useCad } from '../../../cad';
import { useField } from '../../../field';
import { ProjectSelect, useProjects } from '../../../projects';
import { useRun } from '../../state/RunProvider';
import { RunStatus } from '../RunStatus';
import type { ParcelOptions } from '../../api/run-api';

type Source = 'osm' | 'overture';

/** Start Stage 1 with optional parcel boundaries and preliminary road widths. */
export function RunForm() {
  const { boundary, basePoint, baseError } = useBoundary();
  const { selection, needsChoice } = useField();
  const { settings } = useCad();
  const { target } = useProjects();
  const { runId, busy, startExtraction, loadParcelPreview, clearParcelPreview } = useRun();
  const [includeParcels, setIncludeParcels] = useState(true);
  const [parcelMode, setParcelMode] = useState<ParcelOptions['mode']>('auto');
  const [allowRegrid, setAllowRegrid] = useState(true);
  const [parcelUpload, setParcelUpload] = useState<unknown>();
  const [uploadError, setUploadError] = useState('');
  const [parcelRadius, setParcelRadius] = useState(500);
  useEffect(() => { clearParcelPreview(); }, [boundary, basePoint, includeParcels, parcelMode, allowRegrid, parcelUpload, parcelRadius, clearParcelPreview]);
  const parcelOptions: ParcelOptions = { enabled: includeParcels, mode: parcelMode, allow_regrid: allowRegrid,
    ...(parcelMode === 'upload' && { upload: parcelUpload }) };
  const invalidUpload = includeParcels && parcelMode === 'upload' && (!parcelUpload || Boolean(uploadError));
  const [planningWidths, setPlanningWidths] = useState(true);
  // Which button started the run, so only that one shows the spinner.
  const [running, setRunning] = useState<Source | null>(null);

  // Why the buttons are off, shown as their tooltip. Empty when the extraction can start.
  const blocker = !boundary ? 'Choose or draw the project boundary first.'
    : baseError ? 'Fix the CAD base point first.'
      : needsChoice ? 'Choose a location from the field data, or use your own DA.' : '';

  async function run(source: Source) {
    if (!boundary || blocker || invalidUpload) return;
    setRunning(source);
    try {
      await startExtraction({
        boundary: boundary.document,
        source,
        network_type: 'all',
        engineering: { planning_widths: planningWidths, parcels: parcelOptions },
        cad: settings,
        ...(basePoint && { base_point: basePoint }),
        ...(target && { projectId: target.id }),
        ...(selection && { plat_run: selection.plat_run }),
      });
    } finally {
      setRunning(null);
    }
  }

  return <div className="grid grid-cols-1 gap-3">
    <ProjectSelect disabled={busy} />
    <CheckboxField checked={true} onCheckedChange={setIncludeParcels} disabled={true}>
      Parcel boundaries included in every extraction
    </CheckboxField>
    {includeParcels && <>
      <Field label="Preview source">
        <SelectField value={parcelMode} disabled={busy} onChange={event => setParcelMode(event.target.value as ParcelOptions['mode'])}>
          <option value="auto">Automatic (Regrid first, public GIS fallback)</option>
          <option value="public">Public GIS only</option>
          <option value="upload">Uploaded parcel GeoJSON</option>
          <option value="regrid">Regrid API</option>
        </SelectField>
      </Field>
      {parcelMode === 'auto' && <CheckboxField checked={allowRegrid} onCheckedChange={setAllowRegrid} disabled={busy}>
        Use Regrid first (uses account quota)
      </CheckboxField>}
      {parcelMode === 'upload' && <Field label="Parcel GeoJSON file">
        <input type="file" accept=".geojson,.json,application/geo+json" disabled={busy} onChange={async event => {
          const file = event.target.files?.[0];
          setParcelUpload(undefined);
          setUploadError('');
          if (!file) return;
          if (file.size > 5 * 1024 * 1024) { setUploadError('Choose a GeoJSON file smaller than 5 MiB.'); return; }
          try {
            const document: unknown = JSON.parse(await file.text());
            if (!document || typeof document !== 'object' || !('type' in document) || document.type !== 'FeatureCollection') throw new Error();
            setParcelUpload(document);
          } catch { setUploadError('Choose a valid WGS84 parcel GeoJSON FeatureCollection.'); }
        }} />
      </Field>}
      {uploadError && <Notice tone="error">{uploadError}</Notice>}
      {!boundary && <Field label="Parcel search radius (metres)">
        <input type="number" min={50} max={5000} value={parcelRadius} disabled={busy} onChange={event => setParcelRadius(Number(event.target.value))} />
      </Field>}
      <Button variant="secondary" disabled={busy || (!boundary && !basePoint) || Boolean(baseError) || invalidUpload}
        onClick={() => void loadParcelPreview({ ...(boundary ? { boundary: boundary.document } : basePoint ? { base_point: basePoint } : {}),
          ...(runId && { context_run: runId }), radius_m: parcelRadius, parcels: parcelOptions })}>
        Show parcels on map
      </Button>
      <p className="text-xs text-surface-500">Stage 1 always tries Regrid, then public GIS. ROW frontage alignment is applied during Stage 1 where a clear match exists; preview alone shows source parcels. House numbers appear when zoomed in; click a parcel or number for address, parcel ID and source. Public coverage varies by location. Preview uses the DA boundary, or the radius around your base point. Stage 1 saves parcels in map and CAD exports.</p>
    </>}
    <CheckboxField checked={planningWidths} onCheckedChange={setPlanningWidths} disabled={busy}>
      Estimate missing road widths for preliminary edges
    </CheckboxField>
    <Hint content={busy ? '' : blocker}>
      <Button disabled={busy || Boolean(blocker) || invalidUpload} onClick={() => void run('osm')}>
        {running === 'osm' && <Spinner label="Extracting" />}
        Run Stage 1
      </Button>
    </Hint>
    <Hint content={busy ? '' : blocker}>
      <Button variant="secondary" disabled={busy || Boolean(blocker) || invalidUpload} onClick={() => void run('overture')}>
        {running === 'overture' && <Spinner label="Extracting" />}
        Run Stage 1 with Overture
      </Button>
    </Hint>
    <RunStatus />
  </div>;
}
