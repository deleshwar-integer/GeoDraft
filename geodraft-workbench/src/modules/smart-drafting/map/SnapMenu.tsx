import { useEffect, useRef, type KeyboardEvent } from 'react';
import { SNAP_MODES, type SnapMode } from '../core/snap/snap';
import { useWorkspace } from '../state/SmartDraftingProvider';
import type { Pixel } from './view';

const ITEMS: readonly { mode: SnapMode | 'M2P' | 'NONE'; name: string }[] = [
  { mode: 'M2P', name: 'Mid between 2 points' },
  ...Object.entries(SNAP_MODES).map(([mode, { name }]) => ({ mode: mode as SnapMode, name })),
  { mode: 'NONE', name: 'No snap' },
];
const WIDTH = 190, HEIGHT = 25 * ITEMS.length + 10;

/** One snap mode for the next point only. Opens with Shift and the right mouse button. */
export function SnapMenu({ at: [x, y], onClose }: { at: Pixel; onClose(): void }) {
  const { workspace } = useWorkspace(), list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector('button')?.focus(); }, []);

  const onKeyDown = (event: KeyboardEvent) => {
    const buttons = [...list.current?.querySelectorAll('button') ?? []], index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') onClose();
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  return <div ref={list} role="menu" aria-label="Snap for the next point" onKeyDown={onKeyDown}
    className="absolute z-[1100] grid max-h-full overflow-y-auto rounded-md border border-surface-200 bg-surface-0 p-1 text-xs text-surface-800 shadow-lg"
    style={{ left: x, top: y, width: WIDTH, transform: `translate(${x > WIDTH * 2 ? '-100%' : '0'}, ${y > HEIGHT ? '-100%' : `-${Math.min(y, HEIGHT / 2)}px`})` }}>
    {ITEMS.map(({ mode, name }) => <button key={mode} type="button" role="menuitem"
      className="flex items-center justify-between rounded-sm px-2 py-1 text-left hover:bg-surface-100 focus-visible:bg-surface-100 focus-visible:outline-none"
      onClick={() => { workspace.session.override(mode); onClose(); }}>
      {name}<span className="text-surface-400">{mode === 'NONE' ? 'NON' : mode}</span>
    </button>)}
  </div>;
}
