import { useEffect } from 'react';
import { parcelLayer } from '../../layers/lib/parcel-layer';
import { useMap } from '../../map';
import { useRun } from '../state/RunProvider';

/** Parcel evidence preview, independent of road extraction and saved runs. */
export function ParcelPreview() {
  const map = useMap();
  const { parcelPreview } = useRun();
  useEffect(() => {
    if (!parcelPreview) return;
    const layer = parcelLayer(parcelPreview, map).addTo(map);
    const bounds = layer.getBounds();
    if (bounds.isValid()) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 18 });
    return () => { layer.remove(); };
  }, [map, parcelPreview]);
  return null;
}
