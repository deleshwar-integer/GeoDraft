import { describe, expect, it } from 'vitest';
import { isNetworkType, NETWORK_TYPES } from './network-types';

describe('network types', () => {
  it('lists the six networks the engine fetches, all mapped ways first', () => {
    expect(NETWORK_TYPES.map(item => item.value)).toEqual(['all', 'all_public', 'drive', 'drive_service', 'walk', 'bike']);
  });

  it('recognises only those names', () => {
    expect(isNetworkType('walk')).toBe(true);
    expect(isNetworkType('boat')).toBe(false);
    expect(isNetworkType('')).toBe(false);
  });
});
