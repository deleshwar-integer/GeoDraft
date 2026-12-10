import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { Checkbox } from './Checkbox';

interface CheckboxFieldProps {
  checked: boolean;
  onCheckedChange(checked: boolean): void;
  disabled?: boolean;
  /** Optional swatch drawn between the box and the label, for a map layer's colour. */
  swatch?: string;
  className?: string;
  children: ReactNode;
}

/** A checkbox with its label: clicking the text toggles it. The box is the portal's Radix Checkbox. */
export function CheckboxField({ checked, onCheckedChange, disabled, swatch, className, children }: CheckboxFieldProps) {
  return <label className={cn('flex items-center gap-2 py-0.5 text-sm text-surface-700', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer', className)}>
    <Checkbox checked={checked} disabled={disabled} onCheckedChange={value => onCheckedChange(value === true)} />
    {swatch && <i className="inline-block h-1 w-4 rounded-full" style={{ background: swatch }} />}
    <span>{children}</span>
  </label>;
}
