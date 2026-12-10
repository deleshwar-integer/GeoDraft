export function Spinner({ label = 'Working' }: { label?: string }) {
  return <span role="img" aria-label={label} className="inline-block size-3.5 animate-spin rounded-full border-2 border-surface-300 border-t-brand-600" />;
}
