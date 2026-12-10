import type { ReactNode } from 'react';
import { cva } from 'class-variance-authority';
import { cn } from '../../lib/cn';

type Tone = 'info' | 'error' | 'ok' | 'warn';

// The portal's inline note: a tinted surface from the semantic bg/fg token pairs, with an optional icon and action.
const noticeVariants = cva('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 text-xs leading-snug', {
  variants: {
    tone: {
      info: 'border-surface-200 bg-[var(--color-neutral-bg)] text-[var(--color-neutral-fg)]',
      error: 'border-[var(--color-error)]/35 bg-[var(--color-error-bg)] text-[var(--color-error-fg)]',
      ok: 'border-[var(--color-success)]/35 bg-[var(--color-success-bg)] text-[var(--color-success-fg)]',
      warn: 'border-[var(--color-warning)]/35 bg-[var(--color-warning-bg)] text-[var(--color-warning-fg)]',
    } satisfies Record<Tone, string>,
  },
  defaultVariants: { tone: 'info' },
});

interface NoticeProps {
  tone?: Tone;
  icon?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Notice({ tone = 'info', icon, action, children, className }: NoticeProps) {
  return <div role="status" aria-live="polite" className={cn(noticeVariants({ tone }), className)}>
    {icon && <span className="shrink-0" aria-hidden="true">{icon}</span>}
    <div className="min-w-0 flex-1 whitespace-pre-line break-words">{children}</div>
    {action && <div className="shrink-0">{action}</div>}
  </div>;
}
