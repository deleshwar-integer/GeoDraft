import { describe, expect, it } from 'vitest';
import { parseProgress, progressPercent } from './progress';

describe('parseProgress', () => {
  it('returns null when the log has no stage marker', () => {
    expect(parseProgress('')).toBeNull();
    expect(parseProgress('Warning: No roads found\nFetching directed street network')).toBeNull();
  });

  it('reads the stage and drops the trailing dots', () => {
    expect(parseProgress('[2/5] Fetching OpenStreetMap roads...')).toEqual({ step: 2, total: 5, label: 'Fetching OpenStreetMap roads' });
  });

  it('takes the latest stage when several are logged', () => {
    const log = '[1/5] Loading geographic boundary...\n[2/5] Fetching OpenStreetMap roads...\nWarning: No x\n[3/5] Fetching building footprints...\r\n';
    expect(parseProgress(log)?.step).toBe(3);
  });

  it('does not go backwards when a stage is logged again', () => {
    expect(parseProgress('[3/5] Buildings...\n[2/5] Retry roads...')?.step).toBe(3);
  });

  it('ignores impossible markers', () => {
    expect(parseProgress('[0/5] x\n[6/5] y\n[1/0] z')).toBeNull();
  });
});

describe('progressPercent', () => {
  it('counts the running stage as half done', () => {
    expect(progressPercent({ step: 1, total: 5, label: '' })).toBe(10);
    expect(progressPercent({ step: 3, total: 5, label: '' })).toBe(50);
    expect(progressPercent({ step: 5, total: 5, label: '' })).toBe(90);
  });
});
