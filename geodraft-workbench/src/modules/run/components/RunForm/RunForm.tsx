import { useState } from 'react';
import { Button, CheckboxField, Field, Hint, SelectField, Spinner } from '../../../../shared/ui';
import { useBoundary } from '../../../boundary';
import { useCad } from '../../../cad';
import { useField } from '../../../field';
import { isNetworkType, NETWORK_TYPES, type NetworkType } from '../../lib/network-types';
import { useRun } from '../../state/RunProvider';
import { RunStatus } from '../RunStatus';

type Source = 'osm' | 'overture';

/** Start Stage 1: the street network and width option, and the two data sources the engine can draw roads from. */
export function RunForm() {
  const { boundary, basePoint, baseError } = useBoundary();
  const { selection, needsChoice } = useField();
  const { settings } = useCad();
  const { busy, startExtraction } = useRun();
  const [network, setNetwork] = useState<NetworkType>('all');
  const [planningWidths, setPlanningWidths] = useState(true);
  // Which button started the run, so only that one shows the spinner.
  const [running, setRunning] = useState<Source | null>(null);

  // Why the buttons are off, shown as their tooltip. Empty when the extraction can start.
  const blocker = !boundary ? 'Choose or draw the project boundary first.'
    : baseError ? 'Fix the CAD base point first.'
      : needsChoice ? 'Choose a location from the field data, or use your own DA.' : '';

  async function run(source: Source) {
    if (!boundary || blocker) return;
    setRunning(source);
    try {
      await startExtraction({
        boundary: boundary.document,
        source,
        network_type: network,
        engineering: { planning_widths: planningWidths },
        cad: settings,
        ...(basePoint && { base_point: basePoint }),
        ...(selection && { plat_run: selection.plat_run }),
      });
    } finally {
      setRunning(null);
    }
  }

  return <div className="grid grid-cols-1 gap-3">
    <Field label="Street network">
      <SelectField value={network} onChange={event => { if (isNetworkType(event.target.value)) setNetwork(event.target.value); }} disabled={busy}>
        {NETWORK_TYPES.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </SelectField>
    </Field>
    <CheckboxField checked={planningWidths} onCheckedChange={setPlanningWidths} disabled={busy}>
      Estimate missing road widths for preliminary edges
    </CheckboxField>
    <Hint content={busy ? '' : blocker}>
      <Button disabled={busy || Boolean(blocker)} onClick={() => void run('osm')}>
        {running === 'osm' && <Spinner label="Extracting" />}
        Run Stage 1
      </Button>
    </Hint>
    <Hint content={busy ? '' : blocker}>
      <Button variant="secondary" disabled={busy || Boolean(blocker)} onClick={() => void run('overture')}>
        {running === 'overture' && <Spinner label="Extracting" />}
        Run Stage 1 with Overture
      </Button>
    </Hint>
    <RunStatus />
  </div>;
}
