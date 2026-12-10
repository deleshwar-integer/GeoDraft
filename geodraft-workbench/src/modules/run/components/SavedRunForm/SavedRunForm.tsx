import { useEffect, useState, type FormEvent } from 'react';
import { Button, Field, TextInput } from '../../../../shared/ui';
import { RUN_ID_PATTERN, useRun } from '../../state/RunProvider';

/** Reopen a run the engine already finished. */
export function SavedRunForm() {
  const { runId, busy, openSavedRun } = useRun();
  const [value, setValue] = useState(runId);

  useEffect(() => setValue(runId), [runId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    void openSavedRun(value);
  }

  return <form onSubmit={submit} className="grid gap-2">
    <Field label="Saved run ID">
      <TextInput value={value} onChange={event => setValue(event.target.value)} spellCheck={false}
        pattern={RUN_ID_PATTERN.source.slice(1, -1)} placeholder="32-character run ID" required />
    </Field>
    <Button variant="secondary" type="submit" disabled={busy}>Open run</Button>
  </form>;
}
