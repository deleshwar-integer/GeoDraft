export type ShortcutAction =
  | 'history' | 'snap' | 'grid' | 'ortho' | 'gridSnap' | 'polar' | 'tracking' | 'dynamicInput'
  | 'undo' | 'redo' | 'save' | 'commandLine' | 'erase' | 'cancel' | 'selectAll' | 'compare';

/**
 * `works`: the page always gets the key. `browser`: browsers use this key themselves. The page asks for it and usually
 * gets it, but some browsers and modes keep it, so there is a second key.
 */
export type ShortcutSupport = 'works' | 'browser';

export interface ShortcutDefinition { action: ShortcutAction; name: string; key: string; alternate: string; support: ShortcutSupport; note?: string }

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  { action: 'history', name: 'Command history', key: 'F2', alternate: 'Alt+Shift+H', support: 'works' },
  { action: 'snap', name: 'Object snap', key: 'F3', alternate: 'Alt+Shift+S', support: 'browser', note: 'Browsers use F3 to find text.' },
  { action: 'grid', name: 'Grid display', key: 'F7', alternate: 'Alt+Shift+G', support: 'browser', note: 'Browsers use F7 for caret browsing.' },
  { action: 'ortho', name: 'Ortho', key: 'F8', alternate: 'Alt+Shift+O', support: 'works' },
  { action: 'gridSnap', name: 'Grid snap', key: 'F9', alternate: 'Alt+Shift+N', support: 'works' },
  { action: 'polar', name: 'Polar tracking', key: 'F10', alternate: 'Alt+Shift+P', support: 'browser', note: 'Some browsers use F10 for their menu.' },
  { action: 'tracking', name: 'Object snap tracking', key: 'F11', alternate: 'Alt+Shift+T', support: 'browser', note: 'Browsers use F11 for full screen, and keep it while in full screen.' },
  { action: 'dynamicInput', name: 'Dynamic input', key: 'F12', alternate: 'Alt+Shift+D', support: 'browser', note: 'Browsers use F12 for developer tools.' },
  { action: 'undo', name: 'Undo', key: 'Ctrl+Z', alternate: '', support: 'works' },
  { action: 'redo', name: 'Redo', key: 'Ctrl+Y', alternate: 'Ctrl+Shift+Z', support: 'works' },
  { action: 'save', name: 'Save', key: 'Ctrl+S', alternate: 'Alt+Shift+W', support: 'browser', note: 'Browsers use Ctrl+S to save the page.' },
  { action: 'commandLine', name: 'Show or hide the command line', key: 'Ctrl+9', alternate: 'Alt+Shift+9', support: 'browser', note: 'Browsers use Ctrl+9 for the last tab.' },
  { action: 'erase', name: 'Erase the selection', key: 'Delete', alternate: '', support: 'works' },
  { action: 'cancel', name: 'Cancel', key: 'Escape', alternate: '', support: 'works' },
  { action: 'selectAll', name: 'Select all', key: 'Ctrl+A', alternate: '', support: 'works' },
  { action: 'compare', name: 'Compare with the original', key: 'Alt+Shift+C', alternate: '', support: 'works' },
];

/** AutoCAD keys that no web page can have, or that stand for something this workbench does not do. */
export const UNAVAILABLE: readonly { key: string; reason: string }[] = [
  { key: 'Ctrl+N, Ctrl+T, Ctrl+W', reason: 'The browser never passes these on. They open and close windows and tabs.' },
  { key: 'F1', reason: 'Not used. The command reference is in the drafting settings.' },
  { key: 'F4, F5, F6', reason: 'Not used. 3D snaps, isometric planes and dynamic UCS do not apply to 2D road drafting.' },
];

type KeyPress = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

/** A key press as text, such as Alt+Shift+S. Letters and digits go by their place on the keyboard, because Alt and Shift change the character. */
export function keyName({ key, code, ctrlKey, metaKey, altKey, shiftKey }: KeyPress): string {
  const modified = ctrlKey || metaKey || altKey;
  const base = modified && /^(Key|Digit)/.test(code) ? code.replace(/^(Key|Digit)/, '') : key.length === 1 ? key.toUpperCase() : key;
  return [(ctrlKey || metaKey) && 'Ctrl', altKey && 'Alt', shiftKey && 'Shift', base].filter(Boolean).join('+');
}

/** Second keys the engineer chose, by action. An empty text means no second key. */
export type AlternateKeys = Partial<Record<ShortcutAction, string>>;

export const MODIFIERS = ['Control', 'Shift', 'Alt', 'Meta'];
const RESERVED = ['Ctrl+N', 'Ctrl+T', 'Ctrl+W', 'Ctrl+Shift+N', 'Ctrl+Shift+T', 'Ctrl+Shift+W', 'Ctrl+Tab'];

/** Why a key cannot be used for an action, or null when it can. */
export function keyProblem(key: string, action: ShortcutAction, alternates: AlternateKeys): string | null {
  const last = key.split('+').at(-1)!;
  if (MODIFIERS.includes(last)) return 'Press a letter, digit or function key as well.';
  if (RESERVED.includes(key)) return 'The browser never passes this key on.';
  if (!/^F\d+$/.test(last) && !/^(Ctrl|Alt)\+/.test(key)) return 'Typed characters go to the command line. Use Ctrl, Alt or a function key.';
  const other = SHORTCUTS.find(item => item.action !== action && (item.key === key || (alternates[item.action] ?? item.alternate) === key));
  return other ? `${key} is already used for ${other.name.toLowerCase()}.` : null;
}

export class Keymap {
  private readonly actions = new Map<string, ShortcutAction>();
  /** Alternates that were dropped because the key was taken. */
  readonly conflicts: string[] = [];

  constructor(alternates: AlternateKeys = {}) {
    for (const { key, action } of SHORTCUTS) this.actions.set(key, action);
    for (const { action, name, alternate } of SHORTCUTS) {
      const key = alternates[action] ?? alternate;
      if (!key) continue;
      const taken = this.actions.get(key);
      if (taken && taken !== action) this.conflicts.push(`${key} for ${name.toLowerCase()} is already in use.`);
      else this.actions.set(key, action);
    }
  }

  find(event: KeyPress): ShortcutAction | undefined { return this.actions.get(keyName(event)); }
}
