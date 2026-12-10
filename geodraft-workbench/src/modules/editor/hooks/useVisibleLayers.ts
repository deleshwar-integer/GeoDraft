import { useMemo } from 'react';
import { layerKey, useLayers } from '../../layers';
import { MANUAL_LAYER } from '../lib/types';
import { useEditor } from '../state/EditorProvider';

/** Keys of the layers switched on in the layer panel. */
export function useVisibleLayers() {
  const { layers } = useLayers();
  const { state: { doc } } = useEditor();
  return useMemo(() => {
    const visible = new Set(layers.filter(layer => layer.enabled).map(layer => layerKey(layer.entry.name)));
    if (doc.order.some(id => doc.lines[id].manual)) visible.add(MANUAL_LAYER);
    return visible;
  }, [layers, doc]);
}
