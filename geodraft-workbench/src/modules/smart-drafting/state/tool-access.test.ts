import { describe, expect, it, vi } from 'vitest';
import { COMMANDS } from '../core/commands/registry';
import { ROAD_TOOLS } from '../../editor/lib/road-tools';
import { runShortcut } from '../lib/keyboard';
import { DRAFTING_TOOLS, TOOL_GROUPS } from '../lib/tool-catalog';
import { testWorkspace } from './test-workspace';
import { ToolAccess } from './tool-access';

describe('tools the administrator switched off', () => {
  it('does not start them by name, alias, shortcut or repeat, and says why', () => {
    const t = testWorkspace();
    t.type('E'); t.workspace.session.cancel(false);
    t.workspace.restrict(new Set(['ERASE']));
    const before = t.state();
    const refused = (run: () => void) => { t.workspace.session.say('-'); run(); expect(t.last()).toBe('ERASE is switched off by the administrator.'); expect(t.workspace.session.busy).toBe(false); };
    refused(() => t.type('ERASE'));
    refused(() => t.type('e'));
    refused(() => t.workspace.session.enter());
    t.workspace.session.select([t.first]);
    refused(() => runShortcut(t.workspace, 'erase'));
    expect(t.state()).toBe(before);
  });

  it('leaves the running command alone when a refused one is typed or started', () => {
    const t = testWorkspace();
    t.workspace.restrict(new Set(['ZOOM', 'MOVE']));
    t.type('DI', "'Z");
    t.workspace.session.start(COMMANDS.find(item => item.name === 'MOVE')!);
    expect(t.workspace.session.getState().command).toBe('DIST');
  });

  it('does not suggest them, and never runs another command in place of an exact alias', () => {
    const { workspace, last } = testWorkspace();
    workspace.restrict(new Set(['MOVE']));
    workspace.input.type('M');
    expect(workspace.input.completions().map(item => item.text)).not.toContain('MOVE');
    workspace.input.submit();
    expect(last()).toBe('MOVE is switched off by the administrator.');
  });

  it('stays in force when the engineer changes an alias, and ends when the tool is switched on', () => {
    const { workspace, type } = testWorkspace();
    workspace.restrict(new Set(['MOVE']));
    workspace.prefer({ aliases: { XX: 'MOVE' } });
    type('XX');
    expect(workspace.session.busy).toBe(false);
    workspace.restrict(new Set());
    type('XX');
    expect(workspace.session.getState().command).toBe('MOVE');
  });

  it('opens and closes the list of layers, also while another command waits', () => {
    const { workspace, type } = testWorkspace(), open = () => workspace.store.get().tab === 'layers';
    expect(open()).toBe(false);
    workspace.showTab('checks');
    type('LA');
    expect(open()).toBe(true);
    type('DI', "'LAYER");
    expect(workspace.store.get().tab).toBe('checks');
    expect(workspace.session.getState().command).toBe('DIST');
  });

  it('hides the comparison without forgetting that the engineer had it on', () => {
    const { workspace } = testWorkspace({ compare: true });
    workspace.restrict(new Set(['COMPARE']));
    runShortcut(workspace, 'compare');
    expect(workspace.comparing).toBe(false);
    workspace.restrict(new Set());
    expect(workspace.comparing).toBe(true);
  });
});

describe('tool catalogue', () => {
  it('lists every command once, in a group that is shown, under a name the server accepts', () => {
    const names = DRAFTING_TOOLS.map(tool => tool.name);
    expect(new Set(names).size).toBe(COMMANDS.length + ROAD_TOOLS.length + 1);
    expect(names).toHaveLength(COMMANDS.length + ROAD_TOOLS.length + 1);
    for (const { name, group } of DRAFTING_TOOLS) { expect(name).toMatch(/^[A-Z][A-Z0-9]{0,31}$/); expect(TOOL_GROUPS).toContain(group); }
  });
});

/** Every tool that can be switched off on, apart from these. */
const allOnBut = (...off: string[]) => Object.fromEntries(DRAFTING_TOOLS.map(tool => [tool.name, !off.includes(tool.name)]));

describe('saving tool access', () => {
  it('starts with the road editing tools, FILLET, VSNAP, the layer list, undo, redo and save, also when the settings cannot be read', async () => {
    const access = new ToolAccess({ read: async () => { throw new Error('No connection.'); }, save: vi.fn() });
    const on = () => DRAFTING_TOOLS.map(tool => tool.name).filter(name => !access.store.get().disabled.has(name));
    const expected = [...ROAD_TOOLS.map(tool => tool.name), 'FILLET', 'VSNAP', 'LAYER', 'UNDO', 'REDO', 'SAVE', 'SAVEAS', 'CHECKPOINT', 'SECTION', 'NOTE', 'XREF', 'OPEN'];
    expect(on()).toEqual(expected);
    await access.load();
    expect(access.store.get().status).toBe('failed');
    expect(on()).toEqual(expected);
  });

  it('puts what the administrator chose before the default', async () => {
    const access = new ToolAccess({ read: async () => ({ tools: { MOVE: true, FILLET: false, UNDO: false } }), save: vi.fn() });
    await access.load();
    const { disabled } = access.store.get();
    expect(['MOVE', 'FILLET', 'UNDO', 'TRIM', 'ROADCUT'].filter(name => disabled.has(name))).toEqual(['FILLET', 'TRIM']);
  });

  it('shows a change at once and keeps the one made while it was saving', async () => {
    let tools: Record<string, boolean> = allOnBut();
    const access = new ToolAccess({
      read: async () => ({ tools }),
      save: async changes => { tools = { ...tools, ...changes }; return { tools }; },
    });
    await access.load();
    void access.change({ TRIM: false });
    const done = access.change({ COPY: false });
    expect(access.store.get().disabled).toEqual(new Set(['TRIM', 'COPY']));
    expect(access.store.get().saving).toBe(true);
    await done;
    expect(access.store.get()).toMatchObject({ saving: false, problem: null, disabled: new Set(['TRIM', 'COPY']) });
  });

  it('takes a change back when it could not be saved', async () => {
    const access = new ToolAccess({ read: async () => ({ tools: allOnBut('COPY') }), save: async () => { throw new Error('No connection.'); } });
    await access.load();
    await access.change({ TRIM: false });
    expect(access.store.get()).toMatchObject({ disabled: new Set(['COPY']), saving: false, problem: 'No connection.' });
  });

  it('ignores a read that a change overtook', async () => {
    let answer!: (reply: { tools: Record<string, boolean> }) => void;
    const access = new ToolAccess({ read: () => new Promise(done => { answer = done; }), save: vi.fn(async () => ({ tools: allOnBut('TRIM') })) });
    const reading = access.load();
    await access.change({ TRIM: false });
    answer({ tools: allOnBut() });
    await reading;
    expect([...access.store.get().disabled]).toEqual(['TRIM']);
  });
});
