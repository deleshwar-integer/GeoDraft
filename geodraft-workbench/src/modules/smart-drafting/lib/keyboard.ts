import type { DraftingSettings } from '../core/session';
import type { DraftingWorkspace } from '../state/workspace';
import type { ShortcutAction } from './shortcuts';
import { COMPARE_TOOL } from './tool-names';

/** Marks the command line's input box, the one text field whose keys belong to the workbench. */
export const COMMAND_INPUT = 'data-drafting-command';

type Owner = 'workbench' | 'command-line' | 'control' | 'elsewhere';

/** Who a key press belongs to. Text fields, dialogs and menus keep their own keys. */
export function keyOwner(target: EventTarget | null): Owner {
  if (!(target instanceof Element)) return 'workbench';
  if (target.hasAttribute(COMMAND_INPUT)) return 'command-line';
  if (target.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return 'elsewhere';
  if (/^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName) || (target as HTMLElement).isContentEditable) return 'elsewhere';
  // A button reached with Tab keeps Enter, Space and the arrows. Everything else still works.
  return target.closest('button, a, [role="tab"], [role="separator"], [role="checkbox"]') ? 'control' : 'workbench';
}

const TOGGLES: Partial<Record<ShortcutAction, keyof DraftingSettings>> = {
  snap: 'snap', grid: 'grid', ortho: 'ortho', gridSnap: 'gridSnap', polar: 'polar', tracking: 'tracking', dynamicInput: 'dynamicInput',
};

const onOff = (on: boolean) => on ? 'on' : 'off';

/** Run a shortcut. Returns false when there was nothing for it to do, so the key can go on to the rest of the page. */
export function runShortcut(workspace: DraftingWorkspace, action: ShortcutAction, names: Partial<Record<ShortcutAction, string>> = {}): boolean {
  const { session, registry, input } = workspace, { preferences } = workspace.store.get(), start = (name: string) => { session.start(registry.find(name)!); return true; };
  const toggle = TOGGLES[action];
  if (toggle) {
    const on = !session.settings[toggle];
    // Ortho and polar both fix the direction, so only one of them can be on.
    workspace.configure({ [toggle]: on, ...(on && toggle === 'ortho' && { polar: false }), ...(on && toggle === 'polar' && { ortho: false }) });
    session.say(`${names[action] ?? action} ${onOff(on)}`);
    return true;
  }
  switch (action) {
    case 'history': workspace.prefer({ history: !preferences.history, commandLine: true }); return true;
    case 'commandLine': workspace.prefer({ commandLine: !preferences.commandLine }); return true;
    case 'compare':
      if (!workspace.allows(COMPARE_TOOL)) { session.say('Compare is switched off by the administrator.', 'error'); return true; }
      workspace.prefer({ compare: !preferences.compare });
      return true;
    case 'undo':
      // Inside a command Ctrl+Z takes back its last step, when it has one.
      if (session.busy) {
        if (session.getState().prompt?.options?.some(item => item.name === 'Undo')) session.submit('Undo');
        return true;
      }
      return start('UNDO');
    case 'redo': return session.busy || start('REDO');
    case 'save':
      // Saving must not cancel the command that is running.
      if (!session.busy) return start('SAVE');
      session.say(workspace.save() ? 'Edits saved.' : 'There is nothing new to save.');
      return true;
    case 'selectAll': if (!session.busy) session.selectAll(); return true;
    case 'erase': {
      const { selection } = session.getState();
      if (session.busy || !selection.ids.length) return false;
      return start([...selection.vertices.values()].some(set => set.size) ? 'DELVERTEX' : 'ERASE');
    }
    case 'cancel': return input.escape();
  }
  return false;
}

const ROAD_TOOL_KEYS = ['Enter', ' ', 'Escape', 'Backspace', 'Delete'];

/** Whether a key is for the road editing tools: no command is running, nothing is being typed, and it is a key they use. `working` says that one other than Select is in use. */
export function isRoadToolKey({ session, input }: DraftingWorkspace, event: KeyboardEvent, working = false): boolean {
  if (session.busy || input.typed) return false;
  if (event.ctrlKey || event.metaKey) return ['z', 'y'].includes(event.key.toLowerCase());
  // In the command line Enter and Space repeat the last command, unless a line is being drawn, which Enter finishes.
  return ROAD_TOOL_KEYS.includes(event.key) && !(!working && keyOwner(event.target) === 'command-line' && (event.key === 'Enter' || event.key === ' '));
}

/** Handle a key press while drafting. Returns true when the key was used and must not reach the page or the browser. */
export function handleKey(workspace: DraftingWorkspace, event: KeyboardEvent, names?: Partial<Record<ShortcutAction, string>>): boolean {
  const owner = keyOwner(event.target);
  if (owner === 'elsewhere' || event.isComposing) return false;
  const { input, keymap } = workspace, action = keymap.find(event), inBox = owner === 'command-line';
  // In the command line, selecting, deleting and undoing text stay with the text as long as there is any.
  const edits = inBox && !!input.typed && (action === 'selectAll' || action === 'erase' || action === 'undo' || action === 'redo');
  if (action && !edits) return runShortcut(workspace, action, names) || action !== 'cancel';
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  // Enter and Space finish what was typed, even when a button still has the focus.
  if (owner === 'control' && !input.typed && [' ', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown'].includes(event.key)) return false;
  // The box edits its own text, so only the keys with a meaning of their own are taken from it.
  if (inBox && event.key === 'Backspace') return false;
  if (event.key === 'Tab' && !inBox) return false;
  if (input.key(event.key)) return true;
  if (inBox || event.key.length !== 1) return false;
  input.type(input.typed + event.key);
  return true;
}
