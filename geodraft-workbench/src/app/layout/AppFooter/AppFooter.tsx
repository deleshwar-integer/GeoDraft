// Ported from the portal: web/src/components/AppFooter.tsx. The portal pins it to the viewport; here it is the
// last row of the app shell, so the sidebar and the page both end above it and nothing scrolls under it.

/** Where FooterActions portals its controls: the left slot of the footer. */
export const APP_FOOTER_ACTIONS_ID = 'app-footer-actions';

/**
 * Global footer. The left slot is empty until FooterActions fills it; the credit sits at the right.
 * Not overflow-hidden, so a menu opened from the slot can rise out of the footer.
 */
export function AppFooter() {
  return <footer className="flex h-[var(--app-footer-h)] shrink-0 items-center justify-between gap-4 border-t border-surface-200 bg-surface-0 px-4 text-xs text-surface-500 max-sm:pl-14">
    <div id={APP_FOOTER_ACTIONS_ID} className="flex min-w-0 items-center gap-1" />
    <span className="whitespace-nowrap pr-2">
      Design &amp; Developed by <span className="font-semibold text-brand-600">Integer</span>
    </span>
  </footer>;
}
