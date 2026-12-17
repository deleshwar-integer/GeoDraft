import { useEffect, useRef, type ChangeEvent } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '../../../shared/lib/cn';
import { COMMAND_INPUT, keyOwner } from '../lib/keyboard';
import type { HistoryLine } from '../core/session';
import { useCommandInput, useSession, useWorkspace } from '../state/SmartDraftingProvider';
import { keepFocus } from './DraftingToolbar';

const TONES: Record<HistoryLine['tone'], string> = {
  command: 'font-semibold text-surface-900', prompt: 'text-surface-600', info: 'text-surface-700', error: 'text-[var(--color-error-fg)]', result: 'text-[var(--color-success-fg)]',
};
const SHORT_LINES = 2, LONG_LINES = 200;

/** The command line under the map: history, the prompt of the running command, and suggestions while typing. */
export function CommandLine() {
  const { workspace, status, preferences } = useWorkspace(), { prompt, command, history } = useSession(), { typed, highlighted } = useCommandInput();
  const box = useRef<HTMLInputElement>(null), log = useRef<HTMLDivElement>(null), completions = workspace.input.completions(), long = preferences.history;
  const lines = history.slice(long ? -LONG_LINES : -SHORT_LINES);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [history, long]);
  // Text typed over the map continues in the box, and the box is ready as soon as drafting starts. Another text field keeps the focus.
  useEffect(() => {
    if ((!typed && status !== 'ready') || ['command-line', 'elsewhere'].includes(keyOwner(document.activeElement))) return;
    if (typed) box.current?.setSelectionRange(typed.length, typed.length);
    box.current?.focus();
  }, [typed, status]);

  if (!preferences.commandLine) return null;
  return <section aria-label="Command line" className="relative border-t border-surface-200 bg-surface-0 font-mono text-[11.5px] leading-[1.45]">
    <div ref={log} role="log" aria-label="Command history" className={cn('overflow-y-auto px-3 pt-1', long ? 'h-44' : 'h-[38px]')}>
      {lines.map(line => <p key={line.id} className={cn('whitespace-pre-wrap break-words', TONES[line.tone])}>{line.text}</p>)}
    </div>
    <div className="flex items-center gap-2 px-3 py-1">
      <span className="shrink-0 font-semibold text-brand-600">{command ?? 'Command'}</span>
      {prompt && <span className="min-w-0 shrink text-surface-800">{prompt.text}</span>}
      {prompt?.options?.map(item => <button key={item.key} type="button" {...keepFocus} onClick={() => workspace.session.submit(item.name)}
        className="shrink-0 rounded-sm border border-surface-200 px-1.5 text-brand-700 hover:bg-surface-100">{item.name}</button>)}
      {prompt?.fallback && <span className="shrink-0 text-surface-500">&lt;{prompt.fallback}&gt;</span>}
      <input ref={box} {...{ [COMMAND_INPUT]: '' }} value={typed} disabled={status !== 'ready'} spellCheck={false} autoComplete="off" autoCapitalize="off"
        role="combobox" aria-expanded={completions.length > 0} aria-controls="drafting-completions" aria-autocomplete="list" aria-label={prompt ? prompt.text : 'Type a command'}
        aria-activedescendant={highlighted >= 0 ? `drafting-completion-${highlighted}` : undefined} placeholder={prompt ? '' : 'Type a command or an alias, for example F'}
        onChange={(event: ChangeEvent<HTMLInputElement>) => workspace.input.type(event.target.value)}
        className="min-w-24 flex-1 bg-transparent py-0.5 text-surface-900 outline-none placeholder:text-surface-400" />
      <button type="button" {...keepFocus} aria-label={long ? 'Shorten the history' : 'Show the history'} aria-expanded={long} onClick={() => workspace.prefer({ history: !long })}
        className="shrink-0 rounded-sm p-0.5 text-surface-500 hover:bg-surface-100">{long ? <ChevronDown size={14} /> : <ChevronUp size={14} />}</button>
    </div>
    {completions.length > 0 && <ul id="drafting-completions" role="listbox" aria-label="Suggestions"
      className="absolute bottom-full left-3 z-[1100] mb-1 w-[26rem] max-w-[90%] rounded-md border border-surface-200 bg-surface-0 p-1 shadow-lg">
      {completions.map((item, index) => <li key={item.text} id={`drafting-completion-${index}`} role="option" aria-selected={index === highlighted} {...keepFocus}
        onClick={() => { workspace.input.accept(item); workspace.input.submit(); }}
        className={cn('flex cursor-pointer gap-3 rounded-sm px-2 py-0.5 hover:bg-surface-100', (index === highlighted || (highlighted < 0 && index === 0)) && 'bg-surface-100')}>
        <span className="w-24 shrink-0 font-semibold text-surface-900">{item.text}</span><span className="truncate text-surface-500">{item.detail}</span>
      </li>)}
    </ul>}
  </section>;
}
