import type { InputHTMLAttributes } from 'react';
import { Search } from 'lucide-react';
import { cn } from '../../lib/cn';
import { TextInput } from '../TextInput';

/** A text field with a leading search icon. Put the width on className, for example "w-72". */
export function SearchInput({ className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return <div className={cn('relative w-64', className)}>
    <Search size={14} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-surface-400" />
    <TextInput type="search" className="w-full pl-8" {...props} />
  </div>;
}
