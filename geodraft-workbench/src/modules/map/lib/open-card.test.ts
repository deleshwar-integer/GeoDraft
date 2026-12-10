import { describe, expect, it } from 'vitest';
import { nextOpenCard } from './open-card';

describe('nextOpenCard', () => {
  it('opens a card when none is open', () => {
    expect(nextOpenCard(null, 'layers', true)).toBe('layers');
  });

  it('closes the other card when one opens', () => {
    expect(nextOpenCard('options', 'layers', true)).toBe('layers');
    expect(nextOpenCard('layers', 'options', true)).toBe('options');
  });

  it('closes the card that asks to close', () => {
    expect(nextOpenCard('layers', 'layers', false)).toBeNull();
  });

  it('keeps another card open when a closed card reports closing', () => {
    // Clicking the Options button first dismisses Layers, which reports "closed" after Options opened.
    expect(nextOpenCard('options', 'layers', false)).toBe('options');
    expect(nextOpenCard(null, 'layers', false)).toBeNull();
  });
});
