import { describe, expect, it } from 'vitest';
import { readCoordinates } from './coordinates';

describe('typed reference coordinates', () => {
  it('reads drawing and geographic coordinates with labels', () => {
    expect(readCoordinates('1099000.5, 2099000 CP1\n\nLL 42.4285, -87.9078, west curb\n10 20')).toEqual({ problem: null, points: [
      { x: 1099000.5, y: 2099000, label: 'CP1' }, { lat: 42.4285, lng: -87.9078, label: 'west curb' }, { x: 10, y: 20 },
    ] });
  });
  it('names the line that is wrong and takes nothing', () => {
    expect(readCoordinates('1, 2\nnorth corner')).toEqual({ points: [], problem: 'Line 2 is not a coordinate.' });
    expect(readCoordinates('1-2, 3').problem).toContain('Line 1');
    expect(readCoordinates(' \n').problem).toContain('at least one');
  });
});
