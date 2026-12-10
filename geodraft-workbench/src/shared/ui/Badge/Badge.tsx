import type { HTMLAttributes } from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/cn';

// Status pill on the semantic bg/fg token pairs.
export const badgeVariants = cva('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-0.5 text-2xs font-semibold', {
  variants: {
    tone: {
      neutral: 'bg-[var(--color-neutral-bg)] text-[var(--color-neutral-fg)]',
      success: 'bg-[var(--color-success-bg)] text-[var(--color-success-fg)]',
      warning: 'bg-[var(--color-warning-bg)] text-[var(--color-warning-fg)]',
      error: 'bg-[var(--color-error-bg)] text-[var(--color-error-fg)]',
      info: 'bg-[var(--color-info-bg)] text-[var(--color-info-fg)]',
      accent: 'bg-[var(--color-accent-bg)] text-[var(--color-accent-fg)]',
      outline: 'border border-surface-300 bg-transparent text-surface-600',
    },
  },
  defaultVariants: { tone: 'neutral' },
});

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ tone }), className)} {...props} />;
}
