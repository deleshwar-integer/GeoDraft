import type { ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

interface SwitchProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role' | 'type'> {
  checked: boolean;
  onCheckedChange(checked: boolean): void;
}

/** An on/off switch for a setting that applies at once. Inside a <label>, clicking the text switches it too. */
export function Switch({ checked, onCheckedChange, className, ...props }: SwitchProps) {
  return <button type="button" role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)}
    className={cn('relative h-[18px] w-8 shrink-0 cursor-pointer rounded-full transition-colors duration-150 disabled:cursor-not-allowed disabled:opacity-50',
      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-surface-0',
      checked ? 'bg-brand-600' : 'bg-surface-300', className)} {...props}>
    <span aria-hidden="true" className={cn('absolute top-0.5 left-0.5 size-3.5 rounded-full bg-white shadow-sm transition-transform duration-150 motion-reduce:transition-none', checked && 'translate-x-3.5')} />
  </button>;
}
