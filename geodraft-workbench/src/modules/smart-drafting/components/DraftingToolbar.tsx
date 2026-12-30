import { Settings2, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Tooltip } from '../../../shared/ui';
import { cn } from '../../../shared/lib/cn';
import { ROAD_TOOL_ICONS, ROAD_TOOLS, useRoadTool } from '../../editor';
import { COMMANDS, type CommandDefinition } from '../core/commands/registry';
import { COMMAND_GROUPS, COMPARE_SUMMARY, toolIcon } from '../lib/tool-catalog';
import { COMPARE_TOOL } from '../lib/tool-names';
import { useRoadToolsActive, useSession, useWorkspace } from '../state/SmartDraftingProvider';
import { SettingsDialog } from './SettingsDialog';

/** The mouse must not move the keyboard focus to a button, or Space would press it again and not confirm the command. */
export const keepFocus = { onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() };

function ToolButton({ label, hint, icon: Icon, pressed, disabled, onClick }: { label: string; hint: string; icon: LucideIcon; pressed?: boolean; disabled?: boolean; onClick(): void }) {
  return <Tooltip content={<><strong>{label}</strong><br />{hint}</>} side="bottom" delayDuration={350}>
    <button type="button" aria-label={`${label}. ${hint}`} aria-pressed={pressed} disabled={disabled} onClick={onClick} {...keepFocus}
      className={cn('grid size-7 place-items-center rounded-sm text-surface-700 transition-colors hover:bg-surface-100 disabled:opacity-40',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500', pressed && 'bg-brand-600 text-white hover:bg-brand-600')}>
      <Icon size={15} aria-hidden="true" />
    </button>
  </Tooltip>;
}

/** The road editing tools. Using one ends the running command, which gives the map back to them. */
function RoadTools() {
  const { workspace } = useWorkspace(), { active, ready, choose } = useRoadTool(), free = useRoadToolsActive(true);
  return <div role="group" aria-label="Edit tool" className="flex items-center gap-0.5 border-r border-surface-200 pr-1">
    {ROAD_TOOLS.filter(({ name }) => workspace.allows(name)).map(({ name, label, summary }) => <ToolButton key={name} label={label} hint={`${summary}.`} icon={ROAD_TOOL_ICONS[name]}
      pressed={free && active === name} disabled={!ready} onClick={() => { workspace.session.cancel(false); choose(name); }} />)}
  </div>;
}

/** The road editing tools, then every command the administrator allows as a button, in the groups of the command list. */
export function DraftingToolbar({ className }: { className?: string }) {
  const { workspace, status, preferences, tab } = useWorkspace(), { command } = useSession(), [settings, setSettings] = useState(false), ready = status === 'ready';
  const groups = COMMAND_GROUPS.map(group => ({ group, items: COMMANDS.filter(item => item.group === group && workspace.allows(item.name)) })).filter(({ items }) => items.length);
  const hint = (item: CommandDefinition) => {
    const names = workspace.registry.aliasesOf(item);
    return `${item.summary}.${names.length ? ` Alias ${names.join(', ')}.` : ''}${item.keys ? ` Key ${item.keys}.` : ''}`;
  };
  const blocked = (name: string) => !ready || (name === 'UNDO' && !workspace.canUndo) || (name === 'REDO' && !workspace.canRedo);

  return <div role="toolbar" aria-label="Drafting commands" className={cn('flex flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-surface-200 bg-surface-0 px-2 py-1', className)}>
    <RoadTools />
    {groups.map(({ group, items }) => <div key={group} role="group" aria-label={group} className="flex items-center gap-0.5 border-r border-surface-200 pr-1">
      {items.map(item => <ToolButton key={item.name} label={item.name} hint={hint(item)} icon={toolIcon(item.name)}
        pressed={command === item.name || (item.name === 'LAYER' && tab === 'layers')} disabled={blocked(item.name)} onClick={() => workspace.session.start(item)} />)}
    </div>)}
    {workspace.allows(COMPARE_TOOL) && <ToolButton label="Compare" hint={`${COMPARE_SUMMARY}.`} icon={toolIcon(COMPARE_TOOL)} pressed={preferences.compare} disabled={!ready} onClick={() => workspace.prefer({ compare: !preferences.compare })} />}
    <ToolButton label="Settings" hint="Snaps, limits, aliases, shortcuts and the command list." icon={Settings2} onClick={() => setSettings(true)} />
    <SettingsDialog open={settings} onOpenChange={setSettings} />
  </div>;
}
