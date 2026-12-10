import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

interface FieldProps {
  label: string;
  hint?: string;
  className?: string;
  /** Wrap in a div instead of a label. For a control that renders its own label (FileInput), since labels cannot nest. */
  group?: boolean;
  children: ReactNode;
}

/**
 * A caption and hint around a single form control. By default the caption is a label, so clicking it focuses the control.
 * The one column is minmax(0, 1fr), so a control with long text (a select showing a long choice) shrinks to the panel
 * instead of widening it.
 */
export function Field({ label, hint, className, group = false, children }: FieldProps) {
  const Root = group ? 'div' : 'label';
  return <Root className={cn('grid grid-cols-1 gap-1 text-xs font-medium text-surface-500', className)}>
    <span>{label}</span>
    {children}
    {hint && <span className="text-2xs font-normal text-surface-400">{hint}</span>}
  </Root>;
}
