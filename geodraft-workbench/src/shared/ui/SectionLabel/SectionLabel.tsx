import type { ReactNode } from 'react';

export function SectionLabel({ children }: { children: ReactNode }) {
  return <h3 className="text-2xs font-bold uppercase tracking-[0.5px] text-surface-500">{children}</h3>;
}
