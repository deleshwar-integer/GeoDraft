import { useState, type FormEvent } from 'react';
import { Search, X } from 'lucide-react';
import { Button, TextInput } from '../../../../shared/ui';
import type { LngLat } from '../../../../shared/types/geo';
import { parseLatLng } from '../../lib/coordinates';

interface CoordinateSearchProps {
  /** Whether a pin from an earlier search is on the map, so it can be removed. */
  hasPin: boolean;
  onFound(point: LngLat): void;
  onClear(): void;
}

/** Type "latitude, longitude" to go there: the map moves to the place and a pin marks it. */
export function CoordinateSearch({ hasPin, onFound, onClear }: CoordinateSearchProps) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  function submit(event: FormEvent) {
    event.preventDefault();
    const { point, error: problem } = parseLatLng(text);
    setError(problem ?? '');
    if (point) onFound(point);
  }

  return <form onSubmit={submit} className="grid gap-1" role="search" aria-label="Go to coordinates">
    <div className="flex items-center gap-1.5">
      <TextInput value={text} onChange={event => { setText(event.target.value); setError(''); }}
        placeholder="Latitude, longitude" aria-label="Latitude, longitude" aria-invalid={error ? true : undefined}
        spellCheck={false} autoComplete="off" className="h-8 flex-1 text-xs" />
      <Button type="submit" variant="secondary" size="sm" className="size-8 shrink-0 p-0" aria-label="Go to these coordinates"
        title="Go to these coordinates" disabled={!text.trim()}>
        <Search size={11} aria-hidden="true" />
      </Button>
      {hasPin && <Button type="button" variant="ghost" size="sm" className="size-8 shrink-0 p-0" aria-label="Remove the pin"
        title="Remove the pin" onClick={() => { setText(''); setError(''); onClear(); }}>
        <X size={11} aria-hidden="true" />
      </Button>}
    </div>
    {error && <p role="alert" className="text-xs text-danger">{error}</p>}
  </form>;
}
