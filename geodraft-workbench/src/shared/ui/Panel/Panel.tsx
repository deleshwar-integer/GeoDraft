import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <section className={cn('grid gap-3 rounded-lg border border-surface-200 bg-surface-0 p-3', className)}>{children}</section>;
}
