import { forwardRef, type InputHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** The portal's text field: 1px surface border, brand focus ring. Same classes as the portal's Input. */
export const controlClass =
  'flex h-9 w-full min-w-0 rounded-md border border-surface-200 bg-surface-0 px-3 py-2 text-sm text-surface-900 shadow-sm transition-colors placeholder:text-surface-400 focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:cursor-not-allowed disabled:opacity-50';

export const TextInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  ({ className, ...rest }, ref) => <input ref={ref} className={cn(controlClass, className)} {...rest} />,
);
TextInput.displayName = 'TextInput';
