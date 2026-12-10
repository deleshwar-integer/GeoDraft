import { useEffect } from 'react';
import { Button, Notice, TextInput } from '../../../../shared/ui';
import { useBoundary } from '../../state/BoundaryProvider';

/** The CAD base point: type WGS84 coordinates or pick the point on the map. */
export function BasePointPicker() {
  const { baseInput, baseError, basePoint, picking, setBaseInput, startPicking, stopPicking, centerOnBase } = useBoundary();

  // Leaving the tab must not leave the map waiting for a click.
  useEffect(() => stopPicking, [stopPicking]);

  // A fieldset will not shrink below its content unless told to (min-w-0).
  return <fieldset className="grid min-w-0 grid-cols-1 gap-2 rounded-md border border-surface-200 p-3">
    <legend className="px-1 text-xs font-medium text-surface-500">CAD base point</legend>
    <div className="grid grid-cols-2 gap-2">
      <TextInput inputMode="decimal" placeholder="Longitude" aria-label="Base point longitude" value={baseInput.lon}
        aria-invalid={baseError ? true : undefined} spellCheck={false}
        onChange={event => setBaseInput({ ...baseInput, lon: event.target.value })} />
      <TextInput inputMode="decimal" placeholder="Latitude" aria-label="Base point latitude" value={baseInput.lat}
        aria-invalid={baseError ? true : undefined} spellCheck={false}
        onChange={event => setBaseInput({ ...baseInput, lat: event.target.value })} />
    </div>
    <p className="text-2xs text-surface-400">Enter WGS84 coordinates in decimal degrees or pick a point on the map.</p>
    {baseError && <Notice tone="error">{baseError}</Notice>}
    {picking && <Notice>Click the map to set the base point. Esc cancels.</Notice>}
    <div className="grid gap-2">
      <Button variant="secondary" pressed={picking} onClick={picking ? stopPicking : startPicking}>
        {picking ? 'Cancel picking' : 'Pick on map'}
      </Button>
      <Button disabled={!basePoint} onClick={centerOnBase}>Center map on base point</Button>
    </div>
  </fieldset>;
}
