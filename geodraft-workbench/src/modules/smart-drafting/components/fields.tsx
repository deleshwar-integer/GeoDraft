import { useEffect, useState, type ReactNode } from 'react';
import { TextInput } from '../../../shared/ui';
import { cn } from '../../../shared/lib/cn';
import { fromMetres, toMetres, UNITS, type DrawingUnit } from '../core/geo/units';

interface NumberFieldProps {
  label: string;
  value: number;
  min?: number;
  max?: number;
  suffix?: string;
  digits?: number;
  disabled?: boolean;
  onChange(value: number): void;
}

/** A number that is stored when the engineer leaves the field or presses Enter. A value out of range is refused and shown as such. */
export function NumberField({ label, value, min = -Infinity, max = Infinity, suffix, digits = 3, disabled, onChange }: NumberFieldProps) {
  const shown = String(Number(value.toFixed(digits))), [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const next = Number(text), valid = text.trim() !== '' && next >= min && next <= max;
  const store = () => { if (valid) { if (text !== shown) onChange(next); } else setText(shown); };
  return <label className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-2 text-xs text-surface-600">
    <span>{label}</span>
    <span className="relative">
      <TextInput value={text} inputMode="decimal" disabled={disabled} aria-invalid={!valid} className={cn('h-7 pr-9 text-xs', !valid && 'border-[var(--color-error)]')}
        onChange={event => setText(event.target.value)} onBlur={store} onKeyDown={event => { if (event.key === 'Enter') store(); }} />
      {suffix && <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-2xs text-surface-400">{suffix}</span>}
    </span>
  </label>;
}

/** A length kept in metres and shown in the drawing's unit. */
export function LengthField({ metres, min, max, unit, onChange, ...rest }: Omit<NumberFieldProps, 'value' | 'suffix' | 'min' | 'max'> & { metres: number; min?: number; max?: number; unit: DrawingUnit }) {
  return <NumberField {...rest} value={fromMetres(metres, unit)} suffix={UNITS[unit].symbol} onChange={value => onChange(toMetres(value, unit))}
    min={min === undefined ? undefined : fromMetres(min, unit)} max={max === undefined ? undefined : fromMetres(max, unit)} />;
}

/** Name and value pairs. */
export function Facts({ rows }: { rows: readonly (readonly [name: string, value: ReactNode] | null | false | undefined)[] }) {
  return <dl className="grid grid-cols-[7.5rem_minmax(0,1fr)] gap-x-2 gap-y-1 text-xs">
    {rows.filter(row => !!row).map(([name, value]) => <div key={name} className="contents">
      <dt className="text-surface-500">{name}</dt><dd className="min-w-0 break-words text-surface-800">{value}</dd>
    </div>)}
  </dl>;
}
