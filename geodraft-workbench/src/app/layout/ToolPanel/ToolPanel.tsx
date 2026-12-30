import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { EditorPanel } from '../../../modules/editor';
import { ExportPanel } from '../../../modules/export';
import { ExtractPanel, type ExtractTab } from '../../../modules/run';
import { DraftingPanel } from '../../../modules/smart-drafting';
import { cn } from '../../../shared/lib/cn';
import { TOOL_PANEL_MIN, clampToolPanelWidth, defaultToolPanelWidth, toolPanelMax, type ToolPanelKind } from '../../hooks/useToolPanelWidth';
import type { WorkflowStep } from '../../hooks/useWorkflowStep';

const KEY_STEP = 16;

interface ToolPanelProps {
  step: WorkflowStep;
  kind: ToolPanelKind;
  /** The width the engineer chose, or `null` while the column sits at its maximum. */
  width: number | null;
  /** Called while the engineer drags the edge; `null` puts the column back to its default. */
  onWidthChange(width: number | null): void;
}

/** The tool column beside the map. The sidebar picks the step; this shows that step's controls. The layer list lives
 *  on the map, in the Layers card.
 *  The right edge can be dragged (or arrowed) to another width. */
export function ToolPanel({ step, kind, width, onWidthChange }: ToolPanelProps) {
  // Held here, not in ExtractPanel, so the Extract step reopens on the tab it was left on.
  const [extractTab, setExtractTab] = useState<ExtractTab>('extraction');
  const [dragging, setDragging] = useState(false);
  const columnRef = useRef<HTMLDivElement>(null);

  const currentWidth = () => columnRef.current?.getBoundingClientRect().width ?? toolPanelMax(window.innerWidth);
  const resizeTo = (width: number) => {
    const next = clampToolPanelWidth(width, window.innerWidth);
    // At its default the stored width is dropped, so the column keeps following the default.
    onWidthChange(next === defaultToolPanelWidth(kind, window.innerWidth) ? null : next);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragging || !columnRef.current) return;
    resizeTo(event.clientX - columnRef.current.getBoundingClientRect().left);
  };
  const stopDragging = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    setDragging(false);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const keys: Record<string, () => void> = {
      ArrowLeft: () => resizeTo(currentWidth() - KEY_STEP),
      ArrowRight: () => resizeTo(currentWidth() + KEY_STEP),
      Home: () => resizeTo(TOOL_PANEL_MIN),
      End: () => resizeTo(toolPanelMax(window.innerWidth)),
    };
    const run = keys[event.key];
    if (!run) return;
    event.preventDefault();
    run();
  };

  const max = Math.round(toolPanelMax(window.innerWidth));
  const shown = width === null ? max : Math.min(width, max);

  return <div ref={columnRef} className="relative flex min-h-0 min-w-0">
    <aside aria-label="Workflow tools" className="tool-panel-compact flex min-h-0 min-w-0 flex-1 flex-col gap-4 overflow-y-auto border-b border-surface-200 bg-surface-0 p-4 md:border-b-0 md:border-r">
      {step === 'extract' && <ExtractPanel tab={extractTab} onTabChange={setExtractTab} />}
      {step === 'edit' && <EditorPanel />}
      {step === 'draft' && <DraftingPanel />}
      {step === 'export' && <ExportPanel />}
    </aside>
    {/* Straddles the column's right border: 12px wide hit area, 2px visible line on hover/drag/focus. */}
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize tool panel"
      aria-valuemin={TOOL_PANEL_MIN}
      aria-valuemax={max}
      aria-valuenow={shown}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stopDragging}
      onPointerCancel={stopDragging}
      onDoubleClick={() => onWidthChange(null)}
      onKeyDown={onKeyDown}
      className="group absolute inset-y-0 -right-1.5 z-30 w-3 cursor-col-resize touch-none outline-none max-md:hidden"
    >
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 rounded-full bg-transparent transition-colors',
          'group-hover:bg-brand-500 group-focus-visible:bg-brand-500',
          dragging && 'bg-brand-500',
        )}
      />
    </div>
  </div>;
}
