import { useEffect, useState } from 'react';

/** Matches the length of the `footer-leave` animation in styles/index.css. */
const SHOWN_MS = 3000;

/** The credit, seen for a moment when the app opens. It lies over the page and then goes, so it never takes space from the map. */
export function AppFooter() {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setShown(false), SHOWN_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return <footer className="app-footer pointer-events-none fixed inset-x-0 bottom-0 z-50 flex h-[var(--app-footer-h)] items-center justify-end border-t border-surface-200 bg-surface-0 px-6 text-xs text-surface-500">
    <span>Design &amp; Developed by <span className="font-semibold text-brand-600">Integer</span></span>
  </footer>;
}
