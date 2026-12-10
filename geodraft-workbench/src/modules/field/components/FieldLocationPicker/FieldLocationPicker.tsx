import { Field, SelectField } from '../../../../shared/ui';
import { locationOptionLabel } from '../../lib/field-model';
import { OWN_DA, useField } from '../../state/FieldProvider';

/** After a scan: run the extraction for the whole survey or one road of it, or leave the survey out. */
export function FieldLocationPicker() {
  const { scan, choice, choose } = useField();
  if (!scan?.locations.length) return null;
  return <Field label="Project location from field data"
    hint={choice && choice !== OWN_DA
      ? 'The DA and CAD base point below now follow this location. Change either to adjust it.'
      : 'Choose the whole survey or one road, or use your own DA.'}>
    <SelectField value={choice} onChange={event => choose(event.target.value)}>
      <option value="">Choose a suggested location</option>
      {scan.locations.map(item => <option key={item.key} value={item.key}>{locationOptionLabel(item)}</option>)}
      <option value={OWN_DA}>Use my own DA without this upload</option>
    </SelectField>
  </Field>;
}
