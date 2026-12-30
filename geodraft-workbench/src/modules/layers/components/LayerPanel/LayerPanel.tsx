import { SectionLabel, Skeleton, SkeletonRegion } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { isVisibleLayer, layerKey } from '../../lib/layer-catalog';
import { useLayers } from '../../state/LayersProvider';
import { LayerToggle } from '../LayerToggle';

interface LayerPanelProps {
  /** Layer keys the engineer can edit by hand, for example road_left_edges. */
  editable?: readonly string[];
}

export function LayerPanel({ editable = [] }: LayerPanelProps) {
  const { layers, toggleLayer } = useLayers();
  const { phase } = useRun();
  const loading = layers.length === 0 && (phase === 'extracting' || phase === 'loading');
  return <section className="grid gap-1">
    <SectionLabel>Layers</SectionLabel>
    {loading
      ? <SkeletonRegion label="Loading layers" className="grid gap-2 py-1">
        {[0, 1, 2, 3].map(row => <Skeleton key={row} className="h-5 w-full" />)}
      </SkeletonRegion>
      : layers.length === 0
      ? <p className="text-sm text-muted">Layers appear once a run is open.</p>
      : layers.filter(layer => isVisibleLayer(layer.entry.name)).map(layer => <LayerToggle key={layer.entry.name} layer={layer}
        editable={layerKey(layer.entry.name) !== 'parcel_original' && editable.includes(layerKey(layer.entry.name))}
        onToggle={enabled => toggleLayer(layer.entry.name, enabled)} />)}
  </section>;
}
