import { useEffect, useState } from 'react';
import { getStreetViewKey } from '../api/google-api';

/** The key for Google Street View, or null while it is unknown and when Google is not set up. */
export function useStreetViewKey() {
  const [key, setKey] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    getStreetViewKey().then(value => { if (current) setKey(value); }, () => { if (current) setKey(null); });
    return () => { current = false; };
  }, []);

  return key;
}
