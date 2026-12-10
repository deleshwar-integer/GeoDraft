import { useEffect, useState } from 'react';
import { Button, Field, FileInput, Hint, Notice, SelectField, Spinner, Textarea } from '../../../../shared/ui';
import { previewBoundary } from '../../api/boundary-api';
import { MAX_BOUNDARY_BYTES, parseBoundaryText } from '../../lib/parse-boundary';
import { useBoundary, type BoundaryMode } from '../../state/BoundaryProvider';

interface PreviewMessage {
  tone: 'ok' | 'error';
  text: string;
}

/** Choose the project area (DA): type or draw its corners, or upload a GeoJSON file. */
export function BoundaryPicker() {
  const {
    boundary, mode, corners, cornersError, drawing, setMode, setCorners, fitBoundary, setBoundary, clearBoundary,
    startDrawing, stopDrawing,
  } = useBoundary();
  const [error, setError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  // The corner box shows its problem once it is left, not on every keystroke of a half-typed line.
  const [touched, setTouched] = useState(false);
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<PreviewMessage | null>(null);

  // A different boundary makes an earlier preview result about something else.
  useEffect(() => setPreview(null), [boundary]);

  async function readFile(picked: File | null) {
    setFile(picked);
    if (!picked) return;
    setError('');
    try {
      if (picked.size > MAX_BOUNDARY_BYTES) throw new Error('Choose a GeoJSON boundary up to 5 MiB.');
      setBoundary(parseBoundaryText(await picked.text(), picked.name));
    } catch (problem) {
      clearBoundary();
      setFile(null);
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  }

  function changeMode(next: BoundaryMode) {
    setMode(next);
    setFile(null);
    setError('');
    setTouched(false);
    setPreview(null);
  }

  async function checkBoundary() {
    if (!boundary) return;
    setChecking(true);
    try {
      await previewBoundary(boundary.document);
      fitBoundary();
      setPreview({ tone: 'ok', text: 'DA boundary is ready for extraction.' });
    } catch (problem) {
      setPreview({ tone: 'error', text: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      setChecking(false);
    }
  }

  const shownError = touched ? cornersError : '';

  return <div className="grid grid-cols-1 gap-2">
    <Field label="Project boundary">
      <SelectField value={mode} onChange={event => changeMode(event.target.value as BoundaryMode)}>
        <option value="corners">Draw or enter DA corners</option>
        <option value="file">Upload GeoJSON</option>
      </SelectField>
    </Field>

    {mode === 'file' && <>
      <Field label="Boundary file" group hint="Upload the project boundary as GeoJSON.">
        <FileInput variant="button" accept=".geojson,.json" placeholder="Choose GeoJSON file" value={file} onChange={picked => void readFile(picked)} />
      </Field>
      {boundary && <Button variant="secondary" onClick={() => { clearBoundary(); setFile(null); }}>Clear</Button>}
      {error && <Notice tone="error">{error}</Notice>}
      {boundary && <Notice tone="ok">
        {boundary.name}: {boundary.polygons} {boundary.polygons === 1 ? 'area' : 'areas'}, {boundary.vertices} corners
        {boundary.rings ? '' : '. It declares its own coordinate system, so it is not previewed.'}
      </Notice>}
    </>}

    {mode === 'corners' && <>
      <Field label="DA corner coordinates" hint="Enter one longitude, latitude pair per line in perimeter order, or draw the area on the map.">
        <Textarea
          rows={5}
          size="sm"
          resize="vertical"
          value={corners}
          onChange={event => setCorners(event.target.value)}
          onBlur={() => setTouched(true)}
          tone={shownError ? 'error' : 'default'}
          aria-invalid={Boolean(shownError)}
          placeholder="Longitude, latitude"
          spellCheck={false}
          className="font-mono"
        />
      </Field>
      {shownError && <Notice tone="error">{shownError}</Notice>}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" pressed={drawing} onClick={drawing ? stopDrawing : startDrawing}>
          {drawing ? 'Cancel drawing' : 'Draw on map'}
        </Button>
        <Hint content={boundary ? '' : cornersError || 'Enter at least three corners or draw the area first.'}>
          <Button variant="secondary" disabled={checking || !boundary} onClick={() => void checkBoundary()}>
            {checking && <Spinner label="Checking" />}
            Preview DA boundary
          </Button>
        </Hint>
        {corners && <Button variant="ghost" onClick={() => { clearBoundary(); setTouched(false); }}>Clear</Button>}
      </div>
      {drawing && <Notice>Click each corner on the map. Double-click or press Enter to close the area. Right-click removes the last corner and Esc cancels.</Notice>}
      {preview && <Notice tone={preview.tone}>{preview.text}</Notice>}
    </>}
  </div>;
}
