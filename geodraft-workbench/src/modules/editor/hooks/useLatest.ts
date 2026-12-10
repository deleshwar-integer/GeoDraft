import { useEffect, useRef } from 'react';

/** A ref that always holds the newest value, for event handlers that must not be re-registered. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  useEffect(() => { ref.current = value; });
  return ref;
}
