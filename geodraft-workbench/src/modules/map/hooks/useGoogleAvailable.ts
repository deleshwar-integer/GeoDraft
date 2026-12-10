import { useEffect, useState } from 'react';
import { getGoogleAvailable } from '../api/google-api';

/** Whether Google Satellite can be offered. Asked again each time `active` turns on, so a restarted engine is noticed. */
export function useGoogleAvailable(active: boolean) {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    if (!active) return;
    let current = true;
    getGoogleAvailable().then(value => { if (current) setAvailable(value); }, () => { if (current) setAvailable(false); });
    return () => { current = false; };
  }, [active]);

  return available;
}
