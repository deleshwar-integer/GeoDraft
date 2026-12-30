import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { testWorkspace } from '../state/test-workspace';
import { COMMAND_INPUT, handleKey, isRoadToolKey, keyOwner } from './keyboard';

/** Just enough of an element for deciding who owns a key. `inside` is the role or tag of a parent. */
class FakeElement {
  isContentEditable = false;
  constructor(readonly tagName: string, private readonly inside: string[] = [], private readonly attributes: string[] = []) {}
  hasAttribute(name: string) { return this.attributes.includes(name); }
  closest(selector: string) { return selector.split(',').some(part => this.inside.includes(part.trim())) ? this : null; }
}
const element = (tag: string, inside?: string[], attributes?: string[]) => new FakeElement(tag, inside, attributes) as unknown as Element;
const body = () => element('BODY'), box = () => element('INPUT', [], [COMMAND_INPUT]), field = () => element('INPUT'), button = () => element('BUTTON', ['button']);

const press = (target: Element, key: string, modifiers: Partial<KeyboardEvent> = {}) =>
  ({ target, key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : '', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, isComposing: false, ...modifiers }) as KeyboardEvent;

beforeEach(() => { vi.stubGlobal('Element', FakeElement); });
afterEach(() => vi.unstubAllGlobals());

describe('keyboard isolation', () => {
  it('knows who a key belongs to', () => {
    expect(keyOwner(null)).toBe('workbench');
    expect(keyOwner(body())).toBe('workbench');
    expect(keyOwner(box())).toBe('command-line');
    expect(keyOwner(field())).toBe('elsewhere');
    expect(keyOwner(element('DIV', ['[role="dialog"]']))).toBe('elsewhere');
    expect(keyOwner(element('LI', ['[role="listbox"]']))).toBe('elsewhere');
    expect(keyOwner(button())).toBe('control');
  });

  it('leaves text fields and dialogs every key, shortcuts included', () => {
    const { workspace } = testWorkspace(), before = workspace.session.settings;
    for (const target of [field(), element('BUTTON', ['[role="dialog"]', 'button'])]) {
      for (const key of ['l', 'Delete', 'Escape', 'F3', 'Enter']) expect(handleKey(workspace, press(target, key))).toBe(false);
      expect(handleKey(workspace, press(target, 'z', { ctrlKey: true }))).toBe(false);
    }
    expect(workspace.session.settings).toBe(before);
    expect(workspace.input.typed).toBe('');
  });

  it('types letters pressed over the map and runs them with Enter', () => {
    const { workspace } = testWorkspace();
    expect(handleKey(workspace, press(body(), 'm'))).toBe(true);
    expect(handleKey(workspace, press(body(), 'Enter'))).toBe(true);
    expect(workspace.session.getState().command).toBe('MOVE');
  });

  it('gives Enter to a button that has the focus, unless something was typed', () => {
    const { workspace } = testWorkspace();
    expect(handleKey(workspace, press(button(), 'Enter'))).toBe(false);
    handleKey(workspace, press(button(), 'm'));
    expect(handleKey(workspace, press(button(), 'Enter'))).toBe(true);
    expect(workspace.session.getState().command).toBe('MOVE');
  });

  it('lets the browser keep its own shortcuts', () => {
    const { workspace } = testWorkspace();
    for (const key of ['c', 'p', 'r']) expect(handleKey(workspace, press(body(), key, { ctrlKey: true }))).toBe(false);
    expect(handleKey(workspace, press(body(), 'F5'))).toBe(false);
    expect(handleKey(workspace, press(body(), 'Tab'))).toBe(false);
  });

  it('edits the text in the command line before it edits the drawing', () => {
    const t = testWorkspace(), { workspace } = t;
    t.type('DAL'); t.click([0, 50], [30, 50], [10, 55]);
    workspace.input.type('mo');
    expect(handleKey(workspace, press(box(), 'z', { ctrlKey: true }))).toBe(false);
    expect(handleKey(workspace, press(box(), 'Delete'))).toBe(false);
    expect(t.state().past).toHaveLength(1);
    workspace.input.type('');
    expect(handleKey(workspace, press(box(), 'z', { ctrlKey: true }))).toBe(true);
    expect(t.state().past).toHaveLength(0);
  });

  it('switches the drafting aids, and ortho and polar exclude each other', () => {
    const { workspace } = testWorkspace(), { session } = workspace, on = () => (['snap', 'grid', 'ortho', 'gridSnap', 'polar', 'tracking', 'dynamicInput'] as const).filter(name => session.settings[name]);
    expect(on()).toEqual(['snap', 'tracking', 'dynamicInput']);
    for (const key of ['F3', 'F7', 'F8', 'F9', 'F11', 'F12']) expect(handleKey(workspace, press(body(), key))).toBe(true);
    expect(on()).toEqual(['grid', 'ortho', 'gridSnap']);
    handleKey(workspace, press(body(), 'F10'));
    expect(on()).toEqual(['grid', 'gridSnap', 'polar']);
    expect(handleKey(workspace, press(body(), '9', { ctrlKey: true, code: 'Digit9' }))).toBe(true);
    expect(workspace.store.get().preferences.commandLine).toBe(false);
  });

  it('passes Escape on when there is nothing left to cancel', () => {
    const t = testWorkspace();
    t.type('M');
    expect(handleKey(t.workspace, press(body(), 'Escape'))).toBe(true);
    expect(handleKey(t.workspace, press(body(), 'Escape'))).toBe(false);
  });

  it('erases the selection with Delete, as one step', () => {
    const t = testWorkspace();
    expect(handleKey(t.workspace, press(body(), 'Delete'))).toBe(true);
    expect(t.state().past).toHaveLength(0);
    t.click([25, 0]);
    handleKey(t.workspace, press(body(), 'Delete'));
    t.workspace.session.enter();
    expect(t.doc().lines[t.first]).toBeUndefined();
  });
});

describe('keys of the road editing tools', () => {
  const keys = (target: Element) => [press(target, 'Enter'), press(target, 'Escape'), press(target, 'Delete'), press(target, 'Backspace'), press(target, 'z', { ctrlKey: true })];

  it('are left to them until a command runs or something is typed', () => {
    const { workspace } = testWorkspace(), theirs = () => keys(body()).filter(key => isRoadToolKey(workspace, key)).length;
    expect(theirs()).toBe(5);
    expect(isRoadToolKey(workspace, press(body(), 'f'))).toBe(false);
    workspace.input.type('F');
    expect(theirs()).toBe(0);
    workspace.input.submit();
    expect(workspace.session.getState().command).toBe('FILLET');
    expect(theirs()).toBe(0);
    workspace.session.cancel(false);
    expect(theirs()).toBe(5);
  });

  it('include those pressed in the empty command line, where Enter repeats the last command unless a tool is in use', () => {
    const { workspace } = testWorkspace();
    expect(keys(box()).map(key => isRoadToolKey(workspace, key))).toEqual([false, true, true, true, true]);
    expect(keys(box()).every(key => isRoadToolKey(workspace, key, true))).toBe(true);
  });
});
