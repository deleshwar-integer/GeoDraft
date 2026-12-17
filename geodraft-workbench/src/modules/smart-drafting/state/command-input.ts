import type { CommandRegistry } from '../core/commands/registry';
import type { DraftingSession } from '../core/session';
import { Store } from '../lib/store';

export interface Completion { text: string; detail: string }
interface InputState {
  typed: string;
  /** The completion that Enter would take, or -1 for the text as typed. */
  highlighted: number;
}

const HISTORY_LIMIT = 50;
const MAX_COMPLETIONS = 8;

/** Text being typed at the command line. It lives outside the input box, so typing works with the command line hidden too. */
export class CommandInput {
  readonly store = new Store<InputState>({ typed: '', highlighted: -1 });
  private readonly submitted: string[] = [];
  private recalled = -1;

  constructor(private readonly session: DraftingSession, private readonly registry: () => CommandRegistry) {}

  get typed() { return this.store.get().typed; }

  type(typed: string) {
    this.recalled = -1;
    this.store.set({ typed, highlighted: -1 });
  }

  /** Commands, or the options of the running command, that start with what was typed. */
  completions(): Completion[] {
    const text = this.typed.trim(), { prompt } = this.session.getState();
    if (!text) return [];
    if (prompt && !text.startsWith("'")) {
      const word = text.toUpperCase();
      return (prompt.options ?? []).filter(item => item.key.startsWith(word) || item.name.toUpperCase().startsWith(word)).map(item => ({ text: item.name, detail: 'Option' }));
    }
    const registry = this.registry(), quote = text.startsWith("'") ? "'" : '';
    return registry.complete(text.replace(/^'/, '')).slice(0, MAX_COMPLETIONS)
      .map(command => ({ text: quote + command.name, detail: [registry.aliasesOf(command).join(', '), command.summary].filter(Boolean).join(' · ') }));
  }

  /** Enter or Space. A part of a name runs the first command it matches. */
  submit() {
    const { typed, highlighted } = this.store.get(), options = this.completions(), running = this.session.busy;
    const exact = running && !typed.trim().startsWith("'") ? true : !!this.registry().find(typed.trim().replace(/^'/, ''));
    const text = options[highlighted]?.text ?? (exact ? typed : options[0]?.text ?? typed);
    this.type('');
    if (text.trim() && this.submitted.at(-1) !== text) this.submitted.splice(0, Math.max(0, this.submitted.push(text) - HISTORY_LIMIT));
    this.session.submit(text);
  }

  accept(completion: Completion) { this.type(completion.text); }

  /** Handle an editing key. Returns false for keys that mean nothing here. */
  key(name: string): boolean {
    const { typed, highlighted } = this.store.get(), options = this.completions();
    switch (name) {
      case ' ':
        // Geographic input is the one kind with a space in it.
        if (/^ll(\s+[-+\d.]+,?)?$/i.test(typed)) { this.type(`${typed} `); return true; }
        this.submit();
        return true;
      case 'Enter': this.submit(); return true;
      case 'Tab':
        if (!options.length) return false;
        this.accept(options[Math.max(0, highlighted)]);
        return true;
      case 'Backspace':
        if (!typed) return false;
        this.type(typed.slice(0, -1));
        return true;
      case 'ArrowDown':
      case 'ArrowUp': {
        const step = name === 'ArrowDown' ? 1 : -1;
        if (options.length && this.recalled < 0) {
          this.store.set({ highlighted: Math.max(-1, Math.min(options.length - 1, highlighted + step)) });
          return true;
        }
        const next = Math.min(this.submitted.length - 1, Math.max(-1, this.recalled - step));
        this.store.set({ typed: next < 0 ? '' : this.submitted[this.submitted.length - 1 - next], highlighted: -1 });
        this.recalled = next;
        return true;
      }
      default: return false;
    }
  }

  /** Escape first clears what was typed, then cancels step by step. Returns false when there is nothing left to cancel. */
  escape(): boolean {
    if (this.typed) { this.type(''); return true; }
    const { busy } = this.session, { selection, window, override } = this.session.getState();
    const active = busy || !!window || !!override || selection.ids.length > 0 || selection.vertices.size > 0;
    if (active) this.session.escape();
    return active;
  }
}
