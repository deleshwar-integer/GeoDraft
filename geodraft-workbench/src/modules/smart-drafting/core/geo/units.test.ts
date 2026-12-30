import { describe, expect, it } from 'vitest';
import { lengthsInUnit } from './units';

describe('lengths in messages', () => {
  it('turns the engine\'s metres into the unit of the drawing', () => {
    expect(lengthsInUnit('Elm is 18.288 m wide here. The limit is 1 m.', 'foot')).toBe('Elm is 60.00 ft wide here. The limit is 3.28 ft.');
    expect(lengthsInUnit('It would change the verified 6.096 m width.', 'metre')).toBe('It would change the verified 6.096 m width.');
  });
  it('leaves everything else alone', () => {
    const text = '4 vertices, 12 mm, 35 minutes, M 5 motorway';
    expect(lengthsInUnit(text, 'foot')).toBe(text);
  });
});
