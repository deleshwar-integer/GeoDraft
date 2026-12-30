import { createContext, useContext, useState, type ReactNode } from 'react';

const Name = createContext<string | null>(null);
const SetName = createContext<(change: (name: string | null) => string | null) => void>(() => {});

/** Holds the name of the icon button the pointer or the keyboard is on, so one line can show it instead of a tooltip over the page. */
export function HoveredNameProvider({ children }: { children: ReactNode }) {
  const [name, setName] = useState<string | null>(null);
  return <SetName value={setName}><Name value={name}>{children}</Name></SetName>;
}

export const useSetHoveredName = () => useContext(SetName);

/** The name of the button under the pointer. Without one, `idle`. */
export function HoveredName({ idle }: { idle: string }) {
  const name = useContext(Name);
  return <span aria-hidden className={name ? 'text-surface-900' : 'text-muted'}>{name ?? idle}</span>;
}
