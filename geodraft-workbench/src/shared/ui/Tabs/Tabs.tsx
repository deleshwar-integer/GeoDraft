import { cn } from '../../lib/cn';

interface TabsProps<T extends string> {
  label: string;
  tabs: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onChange(value: T): void;
}

/** Underline tabs, the shape the portal uses. */
export function Tabs<T extends string>({ label, tabs, value, onChange }: TabsProps<T>) {
  return <div role="tablist" aria-label={label} className="flex border-b border-surface-200">
    {tabs.map(tab => <button
      key={tab.id}
      type="button"
      role="tab"
      aria-selected={tab.id === value}
      onClick={() => onChange(tab.id)}
      className={cn(
        '-mb-px cursor-pointer border-b-[2.5px] border-transparent px-4 py-2.5 text-sm font-medium text-surface-600 transition-colors',
        'hover:text-surface-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500',
        tab.id === value && 'border-brand-600 font-bold text-brand-600',
      )}
    >{tab.label}</button>)}
  </div>;
}
