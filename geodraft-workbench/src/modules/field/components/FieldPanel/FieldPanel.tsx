import { useState, type FormEvent } from 'react';
import { Button, Field, FileInput, Hint, Notice, Progress, SelectField, Spinner, TextInput } from '../../../../shared/ui';
import { FIELD_UNITS, formatElapsed, stageLabel, type FieldUnit } from '../../lib/field-model';
import { useField } from '../../state/FieldProvider';

/** Field measurements: upload the survey GeoPackage and preview the road lines it implies. */
export function FieldPanel() {
  const { scan, busy, progress, message, scanField, clearScan } = useField();
  const [file, setFile] = useState<File | null>(null);
  const [unit, setUnit] = useState<FieldUnit | ''>('');
  const [layer, setLayer] = useState('');
  const ready = Boolean(file && unit);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (file && unit) void scanField({ file, unit, layer });
  }

  return <form onSubmit={submit} className="grid grid-cols-1 gap-3">
    <Field label="Field GeoPackage" group>
      <FileInput variant="button" accept=".gpkg,application/geopackage+sqlite3" placeholder="Choose .gpkg file"
        value={file} onChange={setFile} disabled={busy} />
    </Field>
    <Field label="Field measurement unit">
      <SelectField value={unit} onChange={event => setUnit(event.target.value as FieldUnit | '')} disabled={busy}>
        <option value="">Select the unit</option>
        {FIELD_UNITS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </SelectField>
    </Field>
    <details className="grid gap-2 text-xs text-surface-500">
      <summary className="cursor-pointer select-none">Layer option</summary>
      <Field label="GeoPackage layer name">
        <TextInput value={layer} onChange={event => setLayer(event.target.value)} disabled={busy} spellCheck={false}
          maxLength={200} placeholder="Leave blank for a single layer" />
      </Field>
    </details>
    <Hint content={ready ? '' : 'Choose a .gpkg file and its measurement unit first.'}>
      <Button type="submit" disabled={busy || !ready}>
        {busy && <Spinner label="Scanning" />}
        {busy ? 'Processing files…' : 'Scan and preview road lines'}
      </Button>
    </Hint>
    {busy && progress && <div className="grid gap-1.5" role="status">
      <Progress value={100} barClassName="animate-pulse" aria-label="Field scan progress" />
      <p className="text-xs text-surface-500">
        {stageLabel(progress.stage)}
        {progress.elapsed !== undefined && <span className="tabular-nums"> · {formatElapsed(progress.elapsed)}</span>}
      </p>
    </div>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {scan && !busy && <Button variant="secondary" onClick={clearScan}>Clear field scan</Button>}
  </form>;
}
