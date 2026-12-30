import { useState } from 'react';
import { cn } from '../../../shared/lib/cn';
import { Tooltip } from '../../../shared/ui';
import { UNITS } from '../core/geo/units';
import { SHORTCUTS, type ShortcutAction } from '../lib/shortcuts';
import { runShortcut } from '../lib/keyboard';
import { useCursor, useSession, useWorkspace } from '../state/SmartDraftingProvider';
import type { DraftingSettings } from '../core/session';
import { useSaving } from '../../editor';
import { keepFocus } from './DraftingToolbar';

const TOGGLES: readonly { action: ShortcutAction; setting: keyof DraftingSettings; label: string }[] = [
  { action: 'gridSnap', setting: 'gridSnap', label: 'SNAP' }, { action: 'grid', setting: 'grid', label: 'GRID' }, { action: 'ortho', setting: 'ortho', label: 'ORTHO' },
  { action: 'polar', setting: 'polar', label: 'POLAR' }, { action: 'snap', setting: 'snap', label: 'OSNAP' }, { action: 'tracking', setting: 'tracking', label: 'OTRACK' },
  { action: 'dynamicInput', setting: 'dynamicInput', label: 'DYN' },
];
const NAMES = Object.fromEntries(SHORTCUTS.map(({ action, name }) => [action, name]));

/** Follows the mouse, so it is kept apart from the rest. X and Y of the drawing, or latitude and longitude after a click. */
function Coordinates() {
  const { workspace } = useWorkspace(), cursor = useCursor(), [geographic, setGeographic] = useState(false), frame = workspace.drawingFrame();
  const system = frame ? `${frame.crs.id} · ${UNITS[frame.unit].name}` : 'Drawing coordinates not verified';
  const text = () => {
    if (!cursor) return system;
    const xy = geographic ? null : frame?.toDrawing(cursor.at.p);
    if (xy) return `X ${xy[0].toFixed(3)}  Y ${xy[1].toFixed(3)}`;
    const [lng, lat] = cursor.at.ll ?? workspace.drawing().frame.toLngLat(cursor.at.p);
    return `${lat.toFixed(7)}, ${lng.toFixed(7)}`;
  };
  const about = frame
    ? `${system}. Click for ${geographic ? 'X and Y' : 'latitude and longitude'}. The browser matches the drawing to ${(frame.maxErrorM * 1000).toFixed(3)} mm, which is not the accuracy on the ground.`
    : 'X and Y are hidden, because the mapping to the drawing coordinates could not be verified.';
  return <Tooltip content={about} side="top" align="end" size="sm">
    <button type="button" {...keepFocus} aria-label="Coordinates" onClick={() => setGeographic(value => !value)} className="whitespace-pre rounded-sm px-1 hover:bg-surface-200/60">{text()}</button>
  </Tooltip>;
}

const SAVE_TEXT = { opening: 'Opening', saved: 'Saved', unsaved: 'Not saved yet', saving: 'Saving', conflict: 'Not saved: changed elsewhere' } as const;

/** Coordinates, saving and the drafting aids, at the lower right of the map. */
export function StatusBar() {
  const { workspace, run, status, problem } = useWorkspace(), saving = useSaving();
  useSession();
  const { settings } = workspace.session;
  return <div className="drafting-glass pointer-events-auto ml-auto flex min-h-[26px] max-w-full shrink-0 flex-wrap items-center justify-end gap-x-2 rounded-md px-1.5 text-2xs tabular-nums text-surface-700">
    {status === 'ready' ? <Coordinates /> : <span role="status">{status === 'loading' ? 'Reading the coordinates and references of this run…' : problem ?? 'Open a run to start drafting.'}</span>}
    {run && <span aria-live="polite">{SAVE_TEXT[saving.status]}</span>}
    <div role="group" aria-label="Drafting aids" className="flex gap-px">
      {TOGGLES.map(({ action, setting, label }) => {
        const on = settings[setting] === true, shortcut = SHORTCUTS.find(item => item.action === action)!;
        return <Tooltip key={action} content={`${shortcut.name} (${shortcut.key})`} side="top" size="sm">
          <button type="button" {...keepFocus} aria-pressed={on} onClick={() => runShortcut(workspace, action, NAMES)}
            className={cn('rounded-sm px-1 py-0.5 font-semibold', on ? 'bg-brand-600 text-white' : 'text-surface-600 hover:text-surface-900')}>{label}</button>
        </Tooltip>;
      })}
    </div>
  </div>;
}
