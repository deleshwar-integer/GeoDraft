import {
  Activity, AlignHorizontalJustifyStart, ArrowLeftRight, BetweenHorizontalStart, Circle, CircleSlash2, Combine, Copy, CornerUpRight, Crosshair, Eraser, FlipHorizontal2, GitCompare,
  Lock, Magnet, Merge, Minus, Move, Plus, Radius, Redo2, RefreshCw, RotateCw, Ruler, RulerDimensionLine, Save, Scaling, Scissors, Settings2, Slash, Spline, Split, SquareDashed,
  StretchHorizontal, Tangent, Undo2, UnfoldHorizontal, Waves, Waypoints, ZoomIn, type LucideIcon,
} from 'lucide-react';
import { useState } from 'react';
import { Tooltip } from '../../../shared/ui';
import { cn } from '../../../shared/lib/cn';
import { COMMANDS, type CommandDefinition, type CommandGroup } from '../core/commands/registry';
import { useSession, useWorkspace } from '../state/SmartDraftingProvider';
import { SettingsDialog } from './SettingsDialog';

const ICONS: Record<string, LucideIcon> = {
  LINE: Minus, PLINE: Waypoints, ARC: Spline, CIRCLE: Circle,
  MOVE: Move, COPY: Copy, ROTATE: RotateCw, SCALE: Scaling, MIRROR: FlipHorizontal2, ALIGN: AlignHorizontalJustifyStart, STRETCH: StretchHorizontal, OFFSET: BetweenHorizontalStart,
  TRIM: Scissors, EXTEND: UnfoldHorizontal, FILLET: Radius, CHAMFER: CornerUpRight, JOIN: Merge, BREAK: Split, PEDIT: Combine, ERASE: Eraser,
  ADDVERTEX: Plus, DELVERTEX: CircleSlash2, LOCKVERTEX: Lock, SEGARC: Tangent,
  VSNAP: Magnet, DEFORM: Waves, PAIRSHIFT: ArrowLeftRight, CURVEFIT: Slash, ANALYZE: Activity,
  DIST: Ruler, AREA: SquareDashed, ID: Crosshair, DIMALIGNED: RulerDimensionLine,
  ZOOM: ZoomIn, REGEN: RefreshCw, UNDO: Undo2, REDO: Redo2, SAVE: Save,
};
const GROUPS: readonly CommandGroup[] = ['Draw', 'Modify', 'Vertices', 'Correct', 'Measure', 'View'];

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

/** Every command as a button, in the groups of the command list. */
export function DraftingToolbar({ className }: { className?: string }) {
  const { workspace, status, preferences } = useWorkspace(), { command } = useSession(), [settings, setSettings] = useState(false), ready = status === 'ready';
  const hint = (item: CommandDefinition) => {
    const names = workspace.registry.aliasesOf(item);
    return `${item.summary}.${names.length ? ` Alias ${names.join(', ')}.` : ''}${item.keys ? ` Key ${item.keys}.` : ''}`;
  };
  const blocked = (name: string) => !ready || (name === 'UNDO' && !workspace.canUndo) || (name === 'REDO' && !workspace.canRedo);

  return <div role="toolbar" aria-label="Drafting commands" className={cn('flex flex-wrap items-center gap-x-1 gap-y-0.5 border-b border-surface-200 bg-surface-0 px-2 py-1', className)}>
    {GROUPS.map(group => <div key={group} role="group" aria-label={group} className="flex items-center gap-0.5 border-r border-surface-200 pr-1">
      {COMMANDS.filter(item => item.group === group).map(item => <ToolButton key={item.name} label={item.name} hint={hint(item)} icon={ICONS[item.name] ?? Minus}
        pressed={command === item.name} disabled={blocked(item.name)} onClick={() => workspace.session.start(item)} />)}
    </div>)}
    <ToolButton label="Compare" hint="Show the extracted lines under the edited ones." icon={GitCompare} pressed={preferences.compare} disabled={!ready} onClick={() => workspace.prefer({ compare: !preferences.compare })} />
    <ToolButton label="Settings" hint="Snaps, limits, aliases, shortcuts and the command list." icon={Settings2} onClick={() => setSettings(true)} />
    <SettingsDialog open={settings} onOpenChange={setSettings} />
  </div>;
}
