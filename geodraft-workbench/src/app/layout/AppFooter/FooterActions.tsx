// Ported from the portal: web/src/components/FooterActions.tsx.
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { APP_FOOTER_ACTIONS_ID } from './AppFooter';

/**
 * Renders its children into the footer's left slot. They stay where they are in the React tree -- so they keep
 * their contexts -- while appearing in the footer, so any screen can add its own footer controls.
 */
export function FooterActions({ children }: { children: ReactNode }) {
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  // The footer mounts in the same commit as its parent, so look the slot up after mount.
  useEffect(() => setSlot(document.getElementById(APP_FOOTER_ACTIONS_ID)), []);
  return slot ? createPortal(children, slot) : null;
}
