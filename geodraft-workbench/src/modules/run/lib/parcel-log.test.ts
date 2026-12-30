import { describe, expect, it } from 'vitest';
import { parcelLogText } from './parcel-log';

describe('parcel log text', () => {
  it('includes the run, source and technical details', () => {
    const text = parcelLogText([{
      sequence: 1, timestamp: '2026-12-30T12:52:34Z', status: 'error', source: 'County GIS', county: 'Lake County',
      message: 'County GIS is unavailable.', detail: ['Step: parcel ID search', 'Attempt 1: timed out'],
    }], 'abc');
    expect(text).toBe('Run abc\n2026-12-30T12:52:34Z [Unavailable] County GIS, Lake County County GIS is unavailable.\n'
      + '    Step: parcel ID search\n    Attempt 1: timed out');
  });
  it('supports events saved before details existed', () => {
    expect(parcelLogText([{ sequence: 1, timestamp: 't', status: 'info', message: 'Found 1 county.' }])).toBe('t [Info] Found 1 county.');
  });
});
