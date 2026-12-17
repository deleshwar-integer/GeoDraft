import { useEffect, useState } from 'react';
import { useMap } from '../state/MapContext';

/** Rebuild screen-dependent controls once navigation settles, not between held-arrow segments. */
export function useMapViewVersion(enabled = true) {
  const map = useMap();
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancel = () => clearTimeout(timer);
    const schedule = () => {
      cancel();
      timer = setTimeout(() => setVersion(value => value + 1), 100);
    };
    map.on('move', cancel);
    map.on('moveend resize', schedule);
    return () => {
      cancel();
      map.off('move', cancel);
      map.off('moveend resize', schedule);
    };
  }, [map, enabled]);
  return version;
}
