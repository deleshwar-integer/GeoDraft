import { Button, Field, Hint, Notice, SelectField, Spinner, TextInput } from '../../../../shared/ui';
import { AUTO_CRS, crsLabel, DRAWING_UNITS, isDrawingUnit } from '../../lib/cad-model';
import { useCad } from '../../state/CadProvider';

/** The AutoCAD side of an extraction: which coordinate system and drawing unit the DXF is written in. */
export function CadSettings() {
  const {
    target, unit, options, query, searching, note, preview, previewBlocker,
    setQuery, setTarget, setUnit, search, previewCoordinateSystem,
  } = useCad();
  const checking = preview.status === 'loading';

  return <div className="grid grid-cols-1 gap-3">
    <Field label="Find the GIS coordinate system used in AutoCAD">
      <TextInput
        type="search"
        maxLength={160}
        spellCheck={false}
        placeholder="Coordinate system name or code"
        value={query}
        onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          if (!searching) void search();
        }}
      />
    </Field>
    <Hint content={query.trim() ? '' : 'Type a coordinate system name or code first.'}>
      <Button variant="secondary" disabled={searching || !query.trim()} onClick={() => void search()}>
        {searching && <Spinner label="Searching" />}
        Search coordinate systems
      </Button>
    </Hint>

    <Field label="GIS coordinate system" hint={note}>
      <SelectField value={target} onChange={event => setTarget(event.target.value)}>
        <option value={AUTO_CRS}>Automatic from project location</option>
        {options.map(item => <option key={item.id} value={item.id}>{crsLabel(item)}</option>)}
      </SelectField>
    </Field>

    <Field label="Drawing unit used in AutoCAD">
      <SelectField value={unit} onChange={event => { if (isDrawingUnit(event.target.value)) setUnit(event.target.value); }}>
        {DRAWING_UNITS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </SelectField>
    </Field>

    <Hint content={previewBlocker}>
      <Button variant="secondary" disabled={checking || Boolean(previewBlocker)} onClick={() => void previewCoordinateSystem()}>
        {checking && <Spinner label="Checking" />}
        Preview coordinate system
      </Button>
    </Hint>
    {preview.status === 'loading' && <Notice>Checking coordinate systems…</Notice>}
    {preview.status === 'error' && <Notice tone="error">{preview.message}</Notice>}
    {preview.status === 'ready' && <Notice tone="ok">{preview.lines.join('\n')}</Notice>}
  </div>;
}
