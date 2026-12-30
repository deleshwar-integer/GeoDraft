import { Pencil } from 'lucide-react';
import { CheckboxField, Spinner, Tooltip } from '../../../../shared/ui';
import { layerKey, layerStyle } from '../../lib/layer-catalog';
import type { LayerState } from '../../state/LayersProvider';

interface LayerToggleProps {
  layer: LayerState;
  editable: boolean;
  onToggle(enabled: boolean): void;
}

export function LayerToggle({ layer, editable, onToggle }: LayerToggleProps) {
  const { entry, enabled, loading, error, data } = layer;
  const empty = enabled && data !== undefined && data.features.length === 0;
  return <div className="grid gap-0.5">
    <div className="flex items-center justify-between gap-2">
      <CheckboxField checked={enabled} disabled={loading} swatch={layerStyle(layerKey(entry.name)).color}
        className="py-0" onCheckedChange={onToggle}>
        {entry.label}
      </CheckboxField>
      <span className="flex items-center gap-1.5">
        {loading && <Spinner label={`Loading ${entry.label}`} />}
        {editable && <Tooltip content="Editable" side="left"><span role="img" aria-label="Editable" className="text-muted"><Pencil size={10} aria-hidden="true" /></span></Tooltip>}
      </span>
    </div>
    {layerKey(entry.name) === 'parcel_original' && <p className="pl-6 text-xs text-muted">Read-only reference. Check to compare dashed magenta original edges with ROW and cleaned parcel lines.</p>}
    {empty && <p className="pl-6 text-xs text-muted">Nothing in this run.</p>}
    {error && <p className="pl-6 text-xs text-danger">{error}</p>}
  </div>;
}
