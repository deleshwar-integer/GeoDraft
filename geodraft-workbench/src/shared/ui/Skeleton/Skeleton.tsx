import type { HTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/cn';

/** A placeholder block for content that has not loaded. Callers give it the footprint of what will replace it. */
export function Skeleton({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span aria-hidden="true" className={cn('skeleton block rounded-md bg-surface-200', className)} {...props} />;
}

/** Wraps a skeleton tree so assistive tech hears one "loading" message. */
export function SkeletonRegion({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return <div role="status" aria-live="polite" aria-busy="true" className={className}>
    <span className="sr-only">{label}</span>
    {children}
  </div>;
}
