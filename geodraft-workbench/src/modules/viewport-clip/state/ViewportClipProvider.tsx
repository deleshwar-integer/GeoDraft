import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { ClipResult } from '../lib/road-clipper';

interface ViewportClipValue {
  enabled: boolean;
  setEnabled(enabled: boolean): void;
  /** The latest clip for the visible area, or undefined while clipping is off. */
  result: ClipResult | undefined;
  setResult(result: ClipResult | undefined): void;
  /** Why clipping turned itself off, until it is turned on again. The whole roads layer is shown then. */
  failure: string | null;
  fail(reason: string): void;
}

const ViewportClipContext = createContext<ViewportClipValue | null>(null);

export function ViewportClipProvider({ children }: { children: ReactNode }) {
  const [enabled, setEnabled] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<ClipResult>();
  const value = useMemo(() => ({
    enabled, result, setResult, failure,
    setEnabled(next: boolean) {
      setFailure(null);
      setEnabled(next);
    },
    fail(reason: string) {
      setFailure(reason);
      setEnabled(false);
    },
  }), [enabled, result, failure]);
  return <ViewportClipContext.Provider value={value}>{children}</ViewportClipContext.Provider>;
}

export function useViewportClip() {
  const value = useContext(ViewportClipContext);
  if (!value) throw new Error('useViewportClip must be used inside ViewportClipProvider.');
  return value;
}
