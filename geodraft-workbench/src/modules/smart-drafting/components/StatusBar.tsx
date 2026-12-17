import { cn } from '../../../shared/lib/cn';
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

/** Follows the mouse, so it is kept apart from the rest of the bar. */
function Coordinates() {
  const { workspace } = useWorkspace(), cursor = useCursor();
  if (!cursor) return <span className="text-surface-400">Move over the map for coordinates</span>;
  const [lng, lat] = cursor.at.ll ?? workspace.drawing().frame.toLngLat(cursor.at.p), xy = workspace.drawingFrame()?.toDrawing(cursor.at.p);
  return <>
    <span title="Latitude, longitude (WGS84)">{lat.toFixed(7)}, {lng.toFixed(7)}</span>
    {xy && <span title="Drawing coordinates, as in the DXF">X {xy[0].toFixed(3)} Y {xy[1].toFixed(3)}</span>}
  </>;
}

const SAVE_TEXT = { opening: 'Opening', saved: 'Saved', unsaved: 'Not saved yet', saving: 'Saving', conflict: 'Not saved: changed elsewhere' } as const;

export function StatusBar() {
  const { workspace, run, status, problem } = useWorkspace(), saving = useSaving();
  useSession();
  const { settings } = workspace.session, frame = workspace.drawingFrame();
  return <div className="flex min-h-7 flex-wrap items-center gap-x-4 gap-y-0.5 border-t border-surface-200 bg-surface-50 px-3 py-0.5 text-2xs tabular-nums text-surface-600">
    {status === 'ready' ? <Coordinates /> : <span role="status">{status === 'loading' ? 'Reading the coordinates and references of this run…' : problem ?? 'Open a run to start drafting.'}</span>}
    {run && <span title={frame ? `The browser matches the drawing coordinates to ${(frame.maxErrorM * 1000).toFixed(3)} mm. This is not the accuracy on the ground.` : 'X and Y are hidden, because the mapping to the drawing coordinates could not be verified.'}>
      {frame ? `${frame.crs.id} · ${UNITS[frame.unit].name}` : 'Drawing coordinates not verified'}
    </span>}
    <span aria-live="polite">{SAVE_TEXT[saving.status]}</span>
    <div role="group" aria-label="Drafting aids" className="ml-auto flex gap-0.5">
      {TOGGLES.map(({ action, setting, label }) => {
        const on = settings[setting] === true, shortcut = SHORTCUTS.find(item => item.action === action)!;
        return <button key={action} type="button" {...keepFocus} aria-pressed={on} title={`${shortcut.name} (${shortcut.key})`} onClick={() => runShortcut(workspace, action, NAMES)}
          className={cn('rounded-sm px-1.5 py-0.5 font-semibold', on ? 'bg-brand-600 text-white' : 'text-surface-500 hover:bg-surface-200')}>{label}</button>;
      })}
    </div>
  </div>;
}
