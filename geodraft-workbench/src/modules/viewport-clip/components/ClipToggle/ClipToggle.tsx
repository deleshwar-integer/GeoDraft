import { CheckboxField } from '../../../../shared/ui';
import { layerKey, ROAD_LAYER, useLayers } from '../../../layers';
import { useViewportClip } from '../../state/ViewportClipProvider';

export function ClipToggle() {
  const { layers } = useLayers();
  const { enabled, setEnabled, result } = useViewportClip();
  const roads = layers.find(layer => layerKey(layer.entry.name) === ROAD_LAYER);
  const ready = !!roads?.enabled && !!roads.data;

  return <div className="grid gap-0.5">
    <CheckboxField checked={enabled} disabled={!ready} onCheckedChange={setEnabled}>
      Clip mapped roads to the visible area
    </CheckboxField>
    {enabled && result && <p className="pl-6 text-xs text-muted">{result.engine} · {result.ms.toFixed(1)} ms calculation</p>}
    {!ready && <p className="pl-6 text-xs text-muted">Turn on the Mapped roads layer to use this.</p>}
  </div>;
}
