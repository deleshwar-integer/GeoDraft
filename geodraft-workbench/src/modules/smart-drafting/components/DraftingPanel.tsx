import { useState } from 'react';
import { Button, Checkbox, ConfirmDialog, Notice, SectionLabel, Skeleton, SkeletonRegion } from '../../../shared/ui';
import { cn } from '../../../shared/lib/cn';
import { RoadEditingTools, RowDetectCard, SavingNotices } from '../../editor';
import { useRun } from '../../run';
import type { Mode } from '../lib/preferences';
import { useChecks, useRoadToolsActive, useWorkspace } from '../state/SmartDraftingProvider';
import { BatchPanel } from './BatchPanel';
import { Inspector } from './inspector/Inspector';

const MODES: readonly { id: Mode; name: string; text: string }[] = [
  { id: 'manual', name: 'Manual', text: 'You draw and edit. Checks run only when you ask for them.' },
  { id: 'assist', name: 'Assist', text: 'After each edit the surroundings are checked and corrections are suggested. You decide on each one.' },
  { id: 'batch', name: 'Batch', text: 'Checks whole runs and writes a report. Nothing is changed.' },
  { id: 'automatic', name: 'Automatic', text: 'Corrects only the problems you tick below, when you press the button, as one undo step.' },
];

/** Controlled Automatic: off until it is confirmed, and limited to the problems that are ticked. */
function AutomaticControls() {
  const { workspace, run, preferences } = useWorkspace(), { running } = useChecks(), chosen = preferences.automatic;
  return <section className="grid gap-2" aria-label="Automatic corrections">
    <SectionLabel>Correct automatically</SectionLabel>
    {(run?.automatic_conditions ?? []).map(type => <label key={type} className="flex items-center gap-2 text-sm">
      <Checkbox checked={chosen.includes(type)} onCheckedChange={on => workspace.prefer({ automatic: on === true ? [...chosen, type] : chosen.filter(item => item !== type) })} />
      {run?.conditions[type] ?? type}
    </label>)}
    <p className="text-2xs text-surface-500">These follow from the drawing alone. Positions taken from imagery or references always need your approval.</p>
    <Button size="sm" disabled={!chosen.length || running} onClick={() => void workspace.checks.automatic(chosen)}>{running ? 'Checking…' : 'Check and correct the drawing'}</Button>
  </section>;
}

/** The tool column of the Drafting step: the road editing tools, how much the system may do, and the tabs about the drawing. */
export function DraftingPanel() {
  const { workspace, status, problem, preferences } = useWorkspace(), { drawingId, runId } = useRun(), [confirming, setConfirming] = useState(false);
  const { mode } = preferences, roadTools = useRoadToolsActive(true), analyzes = workspace.allows('ANALYZE');
  return <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
    {!runId && <Notice>Extract roads or open a saved run first. Its lines appear here for drafting.</Notice>}
    {status === 'loading' && <SkeletonRegion label="Reading the run" className="grid gap-2"><Skeleton className="h-8 w-full" /><Skeleton className="h-24 w-full" /></SkeletonRegion>}
    {status === 'failed' && <Notice tone="error" action={<Button size="sm" variant="secondary" onClick={() => void workspace.open(runId, drawingId)}>Try again</Button>}>
      The coordinates and verified widths of this run could not be read, so typed commands are off. The road editing tools still work. {problem}
    </Notice>}
    <SavingNotices />
    {runId && roadTools && workspace.allows('ROADBOCROW') && <RowDetectCard />}
    {/* The tools themselves are in the toolbar above the map. While a command runs it has the map, so their controls are away. */}
    {roadTools && <div className="empty:hidden"><RoadEditingTools allows={workspace.allows} toolbar /></div>}
    {/* The modes decide what happens with findings, so without the analysis there is nothing to choose. */}
    {analyzes && <section className="grid gap-2" aria-label="Mode">
      <SectionLabel>Mode</SectionLabel>
      <div role="radiogroup" aria-label="Mode" className="grid grid-cols-2 gap-1.5">
        {MODES.map(({ id, name }) => <button key={id} type="button" role="radio" aria-checked={mode === id} disabled={status !== 'ready'}
          onClick={() => id === 'automatic' ? setConfirming(true) : workspace.prefer({ mode: id })}
          className={cn('rounded-md border px-2 py-1.5 text-sm font-semibold disabled:opacity-50', mode === id ? 'border-brand-500 bg-brand-50 text-brand-700' : 'border-surface-200 text-surface-700 hover:bg-surface-100')}>{name}</button>)}
      </div>
      <p className="text-sm text-surface-500">{MODES.find(item => item.id === mode)?.text}</p>
    </section>}
    {analyzes && status === 'ready' && mode === 'automatic' && <AutomaticControls />}
    {analyzes && status === 'ready' && mode === 'batch' && <BatchPanel />}
    {status === 'ready' && <Inspector />}
    <ConfirmDialog open={confirming} onOpenChange={setConfirming} title="Switch on Controlled Automatic?"
      description="It corrects the kinds of problems you tick, without asking about each one. Every correction is listed, checked by the same rules and undone in one step. It switches off when you reload the page."
      confirmLabel="Switch on" onConfirm={() => workspace.prefer({ mode: 'automatic' })} />
  </div>;
}
