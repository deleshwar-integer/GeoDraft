import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES, loadPreferences, readPreferences, savePreferences } from './preferences';

afterEach(() => vi.unstubAllGlobals());

describe('preferences', () => {
  it('starts in Assist mode with the boundary locked and nothing automatic', () => {
    expect(readPreferences(null)).toEqual(DEFAULT_PREFERENCES);
    expect(DEFAULT_PREFERENCES).toMatchObject({ mode: 'assist', locked: ['boundary'], automatic: [], settings: { confirmEdits: true } });
  });

  it('never comes back in Controlled Automatic', () => {
    expect(readPreferences({ mode: 'automatic' }).mode).toBe('assist');
    expect(readPreferences({ mode: 'batch' }).mode).toBe('batch');
  });

  it('keeps good values and drops damaged ones', () => {
    const read = readPreferences({
      history: 'yes', locked: 'boundary', aliases: { LL: 'ZOOM', X: 4 }, keys: { grid: 'Ctrl+G' }, limits: { outlier_m: 0.2, overshoot_m: 'far', endpoint_gap_m: null },
      settings: { aperturePx: 20, gridSpacingM: null, modes: ['END', 'WRONG'], rules: { widthToleranceM: 0.02, modes: { 'self-crossing': 'warn', boundary: 'loud', unknown: 'off' } } },
    });
    expect(read).toMatchObject({ history: false, locked: ['boundary'], aliases: { LL: 'ZOOM' }, keys: { grid: 'Ctrl+G' }, limits: { outlier_m: 0.2 } });
    expect(read.settings).toMatchObject({ aperturePx: 20, gridSpacingM: DEFAULT_PREFERENCES.settings.gridSpacingM, modes: ['END'] });
    expect(read.settings.rules).toMatchObject({ widthToleranceM: 0.02, modes: { 'self-crossing': 'warn' } });
    expect(read.limits).not.toHaveProperty('overshoot_m');
  });

  it('survives a browser that stores nothing, and comes back from one that does', () => {
    vi.stubGlobal('localStorage', { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
    expect(loadPreferences()).toEqual(DEFAULT_PREFERENCES);
    expect(() => savePreferences(DEFAULT_PREFERENCES)).not.toThrow();
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); } });
    const changed = { ...DEFAULT_PREFERENCES, compare: true, aliases: { W: 'ZOOM' } };
    savePreferences(changed);
    expect(loadPreferences()).toEqual(changed);
  });
});
