import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { ClipResult } from '../lib/road-clipper';

interface ViewportClipValue {
  enabled: boolean;
  setEnabled(enabled: boolean): void;
  /** The latest clip for the visible area, or undefined while clipping is off. */
  result: ClipResult | undefined;
  setResult(result: ClipResult | undefined): void;
}

const ViewportClipContext = createContext<ViewportClipValue | null>(null);

export function ViewportClipProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(false);
  const [result, setResult] = useState<ClipResult>();
  const value = useMemo(() => ({ enabled, setEnabled, result, setResult }), [enabled, result]);
  return <ViewportClipContext.Provider value={value}>{children}</ViewportClipContext.Provider>;
}

export function useViewportClip() {
  const value = useContext(ViewportClipContext);
  if (!value) throw new Error('useViewportClip must be used inside ViewportClipProvider.');
  return value;
}
