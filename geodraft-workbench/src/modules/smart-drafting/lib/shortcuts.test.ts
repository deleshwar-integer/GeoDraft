import { describe, expect, it } from 'vitest';
import { keyName, keyProblem, Keymap, SHORTCUTS, UNAVAILABLE } from './shortcuts';

const press = (key: string, code = '', modifiers: Partial<Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>> = {}) =>
  ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...modifiers });

describe('shortcuts', () => {
  it('has every key of the drafting standard, each used once', () => {
    const keys = SHORTCUTS.map(item => item.key), all = SHORTCUTS.flatMap(item => item.alternate ? [item.key, item.alternate] : [item.key]);
    expect(keys).toEqual(expect.arrayContaining(['F2', 'F3', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12', 'Ctrl+Z', 'Ctrl+Y', 'Ctrl+S', 'Ctrl+9', 'Delete', 'Escape']));
    expect(new Set(all).size).toBe(all.length);
    expect(new Keymap().conflicts).toEqual([]);
  });

  it('gives a second key to every key that browsers use themselves', () => {
    for (const item of SHORTCUTS.filter(other => other.support === 'browser')) expect(item, item.name).toMatchObject({ alternate: expect.stringMatching(/^Alt\+Shift\+/), note: expect.any(String) });
    expect(UNAVAILABLE.length).toBeGreaterThan(0);
  });

  it('reads letters by their place, because Alt and Shift change the character', () => {
    expect(keyName(press('ß', 'KeyS', { altKey: true, shiftKey: true }))).toBe('Alt+Shift+S');
    expect(keyName(press('z', 'KeyZ', { metaKey: true }))).toBe('Ctrl+Z');
    const keymap = new Keymap();
    expect(keymap.find(press('F3'))).toBe('snap');
    expect(keymap.find(press('S', 'KeyS', { altKey: true, shiftKey: true }))).toBe('snap');
    expect(keymap.find(press('l', 'KeyL'))).toBeUndefined();
  });

  it('takes another second key and drops one that is in use', () => {
    const keymap = new Keymap({ grid: 'Ctrl+G', ortho: 'Ctrl+Z', polar: '' });
    expect(keymap.find(press('g', 'KeyG', { ctrlKey: true }))).toBe('grid');
    expect(keymap.find(press('G', 'KeyG', { altKey: true, shiftKey: true }))).toBeUndefined();
    expect(keymap.find(press('z', 'KeyZ', { ctrlKey: true }))).toBe('undo');
    expect(keymap.find(press('P', 'KeyP', { altKey: true, shiftKey: true }))).toBeUndefined();
    expect(keymap.conflicts).toEqual(['Ctrl+Z for ortho is already in use.']);
  });

  it.each([
    ['L', 'Typed characters'], ['Shift+L', 'Typed characters'], ['Alt+Shift', 'Press a letter'], ['Ctrl+T', 'never passes'], ['Ctrl+Z', 'already used for undo'], ['Alt+Shift+S', 'already used for object snap'],
  ])('explains why %s cannot be used', (key, reason) => expect(keyProblem(key, 'grid', {})).toContain(reason));
  it.each(['Ctrl+G', 'Alt+Q', 'F4', 'Alt+Shift+G'])('allows %s', key => expect(keyProblem(key, 'grid', {})).toBeNull());
});
