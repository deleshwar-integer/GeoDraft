import type { ReactNode } from 'react';
import { cn } from '../../../shared/lib/cn';
import { useDraftingRun, useRoadToolsHandover } from '../state/SmartDraftingProvider';
import { CommandLine } from './CommandLine';
import { DraftingToolbar } from './DraftingToolbar';
import { StatusBar } from './StatusBar';

/** Puts the drafting tools around the map. The map itself stays the same element, so its view survives a change of step. */
export function DraftingFrame({ active, children }: { active: boolean; children: ReactNode }) {
  useDraftingRun(active);
  useRoadToolsHandover(active);
  return <div className={cn('size-full', active && 'drafting-frame grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)]')}>
    {active && <DraftingToolbar />}
    {/* The map's panes have z-indexes up to 1100. `isolate` keeps them under dialogs and menus of the page. */}
    <div className={cn('relative isolate size-full min-h-0 min-w-0', active && 'drafting-map')}>
      {children}
      {/* These lie on the map and take no space from it. Between them, clicks reach the map. */}
      {active && <div className="drafting-foot pointer-events-none absolute inset-x-1.5 bottom-1.5 z-[1050] flex items-end gap-2"><CommandLine /><StatusBar /></div>}
    </div>
  </div>;
}
