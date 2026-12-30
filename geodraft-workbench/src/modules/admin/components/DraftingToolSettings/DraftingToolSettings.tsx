import { useEffect, useMemo, useState } from 'react';
import { Check, Lock, RotateCcw } from 'lucide-react';
import {
  Badge, Button, ConfirmDialog, Notice, SearchInput, SegmentedTabs, segmentedPanelId, segmentedTabId, Spinner, Switch,
} from '../../../../shared/ui';
import { cn } from '../../../../shared/lib/cn';
import { DRAFTING_TOOLS, TOOL_GROUPS, useSmartDrafting, useToolAccess, type DraftingTool, type ToolGroup } from '../../../smart-drafting';

const TABS_ID = 'admin-tool-groups';

function ToolRow({ tool, on, disabled, onChange }: { tool: DraftingTool; on: boolean; disabled: boolean; onChange(on: boolean): void }) {
  const { label, summary, aliases, icon: Icon, alwaysOn } = tool;
  return <li>
    <label className={cn('flex h-full items-center gap-2.5 rounded-md border border-surface-200 px-2.5 py-1.5 transition-colors',
      alwaysOn || disabled ? 'cursor-default' : 'cursor-pointer hover:border-surface-300 hover:bg-surface-50')}>
      <span className={cn('grid size-7 shrink-0 place-items-center rounded-sm', on ? 'bg-brand-50 text-brand-700' : 'bg-surface-100 text-surface-400')}><Icon size={15} aria-hidden="true" /></span>
      <span className="min-w-0 flex-1">
        <span className={cn('block text-xs font-semibold', on ? 'text-surface-900' : 'text-surface-500')}>
          {label}{aliases.length > 0 && <span className="ml-1.5 font-normal text-surface-400">{aliases.join(', ')}</span>}
        </span>
        <span className="block text-2xs leading-snug text-surface-500">{summary}</span>
      </span>
      {alwaysOn ? <Badge tone="neutral"><Lock size={10} aria-hidden="true" /> Always on</Badge>
        : <Switch checked={on} disabled={disabled} aria-label={label} onCheckedChange={onChange} />}
    </label>
  </li>;
}

/** Which drafting tools are available. Every switch is saved on the server at once. */
export function DraftingToolSettings() {
  const { enabled } = useSmartDrafting();
  const { status, disabled, saving, problem, change, load } = useToolAccess();
  const [group, setGroup] = useState<ToolGroup>('Draw'), [query, setQuery] = useState(''), [resetting, setResetting] = useState(false);
  useEffect(() => { void load(); }, [load]);

  const ready = status === 'ready', word = query.trim().toLowerCase();
  const isOn = (tool: DraftingTool) => tool.alwaysOn || !disabled.has(tool.name);
  const shown = DRAFTING_TOOLS.filter(tool => word ? [tool.label, tool.name, tool.summary, ...tool.aliases].some(text => text.toLowerCase().includes(word)) : tool.group === group);
  const tabs = useMemo(() => TOOL_GROUPS.map(value => ({
    value, label: value, badge: DRAFTING_TOOLS.filter(tool => tool.group === value && !tool.alwaysOn && disabled.has(tool.name)).length,
  })), [disabled]);
  const on = DRAFTING_TOOLS.filter(isOn).length, changed = DRAFTING_TOOLS.filter(tool => isOn(tool) !== tool.onByDefault);
  const setAll = (tools: readonly DraftingTool[], on: boolean) => void change(Object.fromEntries(tools.filter(tool => !tool.alwaysOn && isOn(tool) !== on).map(tool => [tool.name, on])));

  return <div className="grid grid-cols-1 gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <SearchInput className="w-56 max-sm:w-full" value={query} placeholder="Search all tools" aria-label="Search all tools" onChange={event => setQuery(event.target.value)} />
      <Badge tone="outline">Applies to all users</Badge>
      {ready && <span className="text-xs text-surface-500">{on} of {DRAFTING_TOOLS.length} on</span>}
      <span role="status" className="flex items-center gap-1 text-xs text-surface-500">
        {saving ? <><Spinner label="Saving" /> Saving…</> : ready && !problem && <><Check size={13} aria-hidden="true" /> Saved</>}
      </span>
      <Button size="sm" variant="secondary" className="ml-auto" disabled={!ready || !changed.length} onClick={() => setResetting(true)}><RotateCcw size={13} aria-hidden="true" /> Reset to default</Button>
    </div>

    {!enabled && <Notice tone="warn">Smart Drafting is switched off on this server, so nobody sees these tools at the moment.</Notice>}
    {problem && <Notice tone="error" action={<Button size="xs" variant="secondary" onClick={() => void load()}>Reload</Button>}>
      {ready ? `The last request did not work, so the switches show the settings saved before it. ${problem}` : `The saved settings could not be read. ${problem}`}
    </Notice>}

    <div className="flex flex-wrap items-center gap-2">
      {word ? <p className="py-1.5 text-xs font-semibold text-surface-700">{shown.length} {shown.length === 1 ? 'tool' : 'tools'} found in all groups</p>
        : <SegmentedTabs<ToolGroup> id={TABS_ID} label="Tool groups. The number shows how many tools are off" size="sm" items={tabs} value={group} onChange={setGroup} />}
      {!word && <div className="ml-auto flex gap-1.5">
        <Button size="xs" variant="secondary" disabled={!ready || shown.every(isOn)} onClick={() => setAll(shown, true)}>Turn all on</Button>
        <Button size="xs" variant="secondary" disabled={!ready || !shown.some(tool => !tool.alwaysOn && isOn(tool))} onClick={() => setAll(shown, false)}>Turn all off</Button>
      </div>}
    </div>

    <div {...(!word && { role: 'tabpanel', id: segmentedPanelId(TABS_ID, group), 'aria-labelledby': segmentedTabId(TABS_ID, group) })}>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {shown.map(tool => <ToolRow key={tool.name} tool={tool} on={isOn(tool)} disabled={!ready} onChange={on => void change({ [tool.name]: on })} />)}
      </ul>
    </div>
    <p className="text-2xs text-surface-500">A tool that is off disappears from the toolbar and does not run from the command line, an alias or a shortcut either. The Draw tools are the road editing tools of the Edit step. They are switched on and off for the Drafting step only. The Edit step keeps all of them. Open windows follow when they are next used.</p>

    <ConfirmDialog open={resetting} onOpenChange={setResetting} title="Reset to default?"
      description={`On for all users: the Draw tools, ${DRAFTING_TOOLS.filter(tool => tool.onByDefault && tool.group !== 'Draw').map(tool => tool.label).join(', ')}. Every other tool is switched off.`}
      confirmLabel="Reset" onConfirm={() => void change(Object.fromEntries(changed.map(tool => [tool.name, tool.onByDefault])))} />
  </div>;
}
