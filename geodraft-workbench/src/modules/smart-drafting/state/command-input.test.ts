import { describe, expect, it } from 'vitest';
import { testWorkspace } from './test-workspace';

function typing() {
  const t = testWorkspace(), { input, session } = t.workspace;
  const keys = (text: string) => { for (const key of text) if (!input.key(key)) input.type(input.typed + key); };
  return { ...t, input, session, keys };
}

describe('typing at the command line', () => {
  it('starts a command by alias with Space or Enter, in any case', () => {
    for (const end of [' ', 'Enter']) for (const alias of ['f', 'F', 'fillet']) {
      const { input, session, keys } = typing();
      keys(alias);
      input.key(end);
      expect(session.getState().command).toBe('FILLET');
      expect(input.typed).toBe('');
    }
  });

  it('completes a part of a name and lets the arrows choose another', () => {
    const { input, session, keys } = typing();
    keys('mir');
    expect(input.completions().map(item => item.text)).toEqual(['MIRROR']);
    input.key('Tab');
    expect(input.typed).toBe('MIRROR');
    input.type('cha');
    input.key('Enter');
    expect(session.getState().command).toBe('CHAMFER');
    session.cancel();
    keys('e');
    expect(input.completions()[0].text).toBe('ERASE');
    input.key('ArrowDown'); input.key('ArrowDown');
    const chosen = input.completions()[1].text;
    input.key('Enter');
    expect(session.getState().command).toBe(chosen);
  });

  it('suggests the options of the running command', () => {
    const { input, keys } = typing();
    keys('f ');
    keys('r');
    expect(input.completions()).toEqual([{ text: 'Radius', detail: 'Option' }]);
  });

  it('keeps the space in a latitude and longitude', () => {
    const { input, session, keys } = typing();
    keys('di ');
    keys('LL 42.4001, -87.9001');
    expect(input.typed).toBe('LL 42.4001, -87.9001');
    input.key('Enter');
    expect(session.getState().prompt).toMatchObject({ state: 'next-point' });
  });

  it('repeats the last command with Space and brings typed lines back with the arrows', () => {
    const { input, session, keys } = typing();
    keys('m ');
    session.cancel();
    input.key(' ');
    expect(session.getState().command).toBe('MOVE');
    session.cancel();
    input.key('ArrowUp');
    expect(input.typed).toBe('m');
    input.key('ArrowDown');
    expect(input.typed).toBe('');
  });

  it('clears the text with Escape first, then the command, then the selection, then nothing', () => {
    const { input, session, keys, click } = typing();
    click([25, 0]);
    keys('m ');
    keys('12');
    expect(input.escape()).toBe(true);
    expect([input.typed, session.getState().command]).toEqual(['', 'MOVE']);
    expect(input.escape()).toBe(true);
    expect(session.getState().command).toBeNull();
    while (session.getState().selection.ids.length) expect(input.escape()).toBe(true);
    expect(input.escape()).toBe(false);
  });

  it('takes custom aliases at once', () => {
    const { workspace, input, session, keys } = typing();
    workspace.prefer({ aliases: { W: 'ZOOM' } });
    keys('w ');
    expect(session.getState().command).toBe('ZOOM');
    expect(input.typed).toBe('');
  });
});
