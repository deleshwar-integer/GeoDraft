import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { cn } from '../../../shared/lib/cn';
import { COMMAND_INPUT, keyOwner } from '../lib/keyboard';
import type { HistoryLine } from '../core/session';
import { useCommandInput, useSession, useWorkspace } from '../state/SmartDraftingProvider';
import { keepFocus } from './DraftingToolbar';

const TONES: Record<HistoryLine['tone'], string> = {
  command: 'font-semibold text-surface-900', prompt: 'text-surface-600', info: 'text-surface-700', error: 'text-[var(--color-error-fg)]', result: 'text-[var(--color-success-fg)]',
};
const LONG_LINES = 200, MESSAGES = 3, MESSAGE_MS = 5000, ERROR_MS = 10_000;

/** The latest messages, over the map for a few seconds. What the engineer typed is left out: the command line has just shown it. */
function Messages({ history, hidden }: { history: readonly HistoryLine[]; hidden: boolean }) {
  const last = history.at(-1)?.id ?? 0, [read, setRead] = useState(last);
  const lines = history.filter(line => line.id > read && line.tone !== 'command' && line.tone !== 'prompt').slice(-MESSAGES), failed = lines.some(line => line.tone === 'error');
  useEffect(() => {
    const timer = setTimeout(() => setRead(last), failed ? ERROR_MS : MESSAGE_MS);
    return () => clearTimeout(timer);
  }, [last, failed]);
  return <div role="log" aria-label="Messages" hidden={hidden} className="absolute bottom-full left-0 mb-1 w-max max-w-[min(36rem,80vw)] space-y-0.5">
    {lines.map(line => <p key={line.id} className={cn('drafting-glass drafting-message w-fit whitespace-pre-wrap break-words rounded-md px-2 py-0.5', TONES[line.tone])}>{line.text}</p>)}
  </div>;
}

/** The command line at the lower left of the map: the prompt of the running command, and above it the messages, the history or suggestions. */
export function CommandLine() {
  const { workspace, status, preferences } = useWorkspace(), { prompt, command, history } = useSession(), { typed, highlighted } = useCommandInput();
  const box = useRef<HTMLInputElement>(null), log = useRef<HTMLDivElement>(null), completions = workspace.input.completions(), long = preferences.history;
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [history, long]);
  // Text typed over the map continues in the box, and the box is ready as soon as drafting starts. Another text field keeps the focus.
  useEffect(() => {
    if ((!typed && status !== 'ready') || ['command-line', 'elsewhere'].includes(keyOwner(document.activeElement))) return;
    if (typed) box.current?.setSelectionRange(typed.length, typed.length);
    box.current?.focus();
  }, [typed, status]);

  if (!preferences.commandLine || status !== 'ready') return null;
  return <section aria-label="Command line" className="relative min-w-0 font-mono text-[11.5px] leading-[1.45]">
    {/* Always there, so a message that arrives while the suggestions close is not missed. */}
    <Messages history={history} hidden={long || completions.length > 0} />
    {long && completions.length === 0 && <div ref={log} role="log" aria-label="Command history" className="drafting-glass pointer-events-auto absolute bottom-full left-0 mb-1 max-h-44 w-[36rem] max-w-[80vw] overflow-y-auto rounded-md px-2 py-1">
      {history.slice(-LONG_LINES).map(line => <p key={line.id} className={cn('whitespace-pre-wrap break-words', TONES[line.tone])}>{line.text}</p>)}
    </div>}
    <div className="drafting-glass pointer-events-auto flex min-h-[26px] flex-wrap items-center gap-x-2 rounded-md px-2">
      <span className="shrink-0 font-semibold text-brand-600">{command ?? '\u203a'}</span>
      {prompt && <span className="min-w-0 shrink text-surface-800">{prompt.text}</span>}
      {prompt?.options?.map(item => <button key={item.key} type="button" {...keepFocus} onClick={() => workspace.session.submit(item.name)}
        className="shrink-0 rounded-sm border border-surface-200 px-1.5 text-brand-700 hover:bg-surface-100">{item.name}</button>)}
      {prompt?.fallback && <span className="shrink-0 text-surface-500">&lt;{prompt.fallback}&gt;</span>}
      <input ref={box} {...{ [COMMAND_INPUT]: '' }} value={typed} disabled={status !== 'ready'} spellCheck={false} autoComplete="off" autoCapitalize="off"
        role="combobox" aria-expanded={completions.length > 0} aria-controls="drafting-completions" aria-autocomplete="list" aria-label={prompt ? prompt.text : 'Type a command'}
        aria-activedescendant={highlighted >= 0 ? `drafting-completion-${highlighted}` : undefined} placeholder={prompt ? '' : 'Type a command'}
        onChange={(event: ChangeEvent<HTMLInputElement>) => workspace.input.type(event.target.value)}
        className="w-32 flex-1 bg-transparent text-surface-900 outline-none placeholder:text-surface-500" />
      <button type="button" {...keepFocus} aria-label={long ? 'Shorten the history' : 'Show the history'} aria-expanded={long} onClick={() => workspace.prefer({ history: !long })}
        className="shrink-0 rounded-sm p-0.5 text-surface-500 hover:text-surface-900">{long ? <ChevronDown size={12} /> : <ChevronUp size={12} />}</button>
    </div>
    {completions.length > 0 && <ul id="drafting-completions" role="listbox" aria-label="Suggestions"
      className="pointer-events-auto absolute bottom-full left-0 mb-1 w-[26rem] max-w-[80vw] rounded-md border border-surface-200 bg-surface-0 p-1 shadow-lg">
      {completions.map((item, index) => <li key={item.text} id={`drafting-completion-${index}`} role="option" aria-selected={index === highlighted} {...keepFocus}
        onClick={() => { workspace.input.accept(item); workspace.input.submit(); }}
        className={cn('flex cursor-pointer gap-3 rounded-sm px-2 py-0.5 hover:bg-surface-100', (index === highlighted || (highlighted < 0 && index === 0)) && 'bg-surface-100')}>
        <span className="w-24 shrink-0 font-semibold text-surface-900">{item.text}</span><span className="truncate text-surface-500">{item.detail}</span>
      </li>)}
    </ul>}
  </section>;
}
