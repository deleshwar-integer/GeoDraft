import type { ReactNode } from 'react';

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border border-surface-200 bg-surface-100 px-1.5 py-px font-mono text-[0.7rem] text-surface-700">{children}</kbd>;
}
