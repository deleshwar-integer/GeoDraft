import type { ReactNode } from 'react';
import { cn } from '../../../shared/lib/cn';
import { useDraftingRun } from '../state/SmartDraftingProvider';
import { CommandLine } from './CommandLine';
import { DraftingToolbar } from './DraftingToolbar';
import { Inspector } from './inspector/Inspector';
import { StatusBar } from './StatusBar';

/** Puts the drafting tools around the map. The map itself stays the same element, so its view survives a change of step. */
export function DraftingFrame({ active, children }: { active: boolean; children: ReactNode }) {
  useDraftingRun(active);
  return <div className={cn('size-full', active && 'grid grid-cols-[minmax(0,1fr)_auto] grid-rows-[auto_minmax(0,1fr)_auto]')}>
    {active && <DraftingToolbar className="col-span-2" />}
    {/* The map's panes have z-indexes up to 1100. `isolate` keeps them under dialogs and menus of the page. */}
    <div className="isolate size-full min-h-0 min-w-0">{children}</div>
    {active && <Inspector />}
    {active && <div className="col-span-2 min-w-0"><CommandLine /><StatusBar /></div>}
  </div>;
}
