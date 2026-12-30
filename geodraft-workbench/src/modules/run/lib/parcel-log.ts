import type { ParcelEvent } from '../api/run-api';

export const PARCEL_STATUS_LABELS: Record<ParcelEvent['status'], string> = {
  running: 'In progress',
  info: 'Info',
  success: 'Complete',
  warning: 'Notice',
  error: 'Unavailable',
};

/** The parcel source log as plain text, technical details included, for pasting into a bug report. */
export function parcelLogText(events: ReadonlyArray<ParcelEvent>, runId = ''): string {
  const lines = events.flatMap(event => [
    [event.timestamp, `[${PARCEL_STATUS_LABELS[event.status]}]`, [event.source, event.county].filter(Boolean).join(', '), event.message]
      .filter(Boolean).join(' '),
    ...(event.detail ?? []).map(line => '    ' + line),
  ]);
  return [runId && `Run ${runId}`, ...lines].filter(Boolean).join('\n');
}
