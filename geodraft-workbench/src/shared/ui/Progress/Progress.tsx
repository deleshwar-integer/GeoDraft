import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

interface ProgressProps extends HTMLAttributes<HTMLDivElement> {
  /** 0 to 100. */
  value: number;
  barClassName?: string;
}

export function Progress({ className, value, barClassName, ...props }: ProgressProps) {
  const pct = Math.min(100, Math.max(0, value));
  return <div role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}
    className={cn('flex h-1.5 w-full overflow-hidden rounded-full bg-surface-200', className)} {...props}>
    <div className={cn('h-full rounded-full transition-[width] duration-300 ease-out', barClassName ?? 'bg-brand-600')} style={{ width: `${pct}%` }} />
  </div>;
}
