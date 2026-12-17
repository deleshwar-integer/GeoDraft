import { Eye, EyeOff, Filter, Lock, LockOpen, Pencil } from 'lucide-react';
import type { ReactNode } from 'react';
import { SectionLabel } from '../../../shared/ui';
import { cn } from '../../../shared/lib/cn';
import { layerKey, layerStyle, useLayers } from '../../layers';
import { sourceLayer } from '../adapter/references';
import { DIMENSION_LAYER } from '../core/commands/inquire';
import { useSession, useWorkspace } from '../state/SmartDraftingProvider';
import { COLOURS } from '../map/painter';
import { keepFocus } from './DraftingToolbar';

const GROUPS: readonly { title: string; layers: readonly string[] }[] = [
  { title: 'Road edges', layers: ['road_left_edges', 'road_right_edges', 'plat_boc_edges', 'plat_row_edges', 'plat_eoc_edges'] },
  { title: 'Centrelines', layers: ['road_centerlines', 'plat_boc_centerlines'] },
  { title: 'Drawn by hand', layers: ['observed_road_edges', DIMENSION_LAYER] },
  { title: 'Outlines', layers: ['engineering_buildings', 'boundary'] },
];
const NAMES: Record<string, string> = {
  road_left_edges: 'Left edges', road_right_edges: 'Right edges', plat_boc_edges: 'BOC', plat_row_edges: 'ROW', plat_eoc_edges: 'EOC', road_centerlines: 'Road centrelines',
  plat_boc_centerlines: 'BOC centrelines', observed_road_edges: 'Drawn lines', [DIMENSION_LAYER]: 'Dimensions', engineering_buildings: 'Buildings', boundary: 'DA boundary',
};
export const layerName = (layer: string) => NAMES[layer] ?? layer.replace(/_/g, ' ');

function IconToggle({ label, on, onClick, children }: { label: string; on: boolean; onClick(): void; children: ReactNode }) {
  return <button type="button" {...keepFocus} aria-label={label} title={label} aria-pressed={on} onClick={onClick}
    className={cn('grid size-6 place-items-center rounded-sm hover:bg-surface-100', on ? 'text-surface-800' : 'text-surface-400')}>{children}</button>;
}

/** Layers with what drafting needs to know about each: shown, locked, selectable, and which one new lines go to. */
export function LayerTree() {
  const { workspace, preferences, layer: current, run, hidden } = useWorkspace(), { layers, toggleLayer } = useLayers();
  useSession();
  const counts = new Map<string, number>(), { selectable } = workspace.session.settings;
  for (const { layer } of workspace.drawing().all()) counts.set(layer, (counts.get(layer) ?? 0) + 1);
  const byKey = new Map(layers.map(item => [layerKey(item.entry.name), item]));

  const filter = (layer: string) => workspace.configure({ selectable: selectable.includes(layer) ? selectable.filter(item => item !== layer) : [...selectable, layer] });
  const others = layers.filter(({ entry }) => !GROUPS.some(group => group.layers.includes(layerKey(entry.name))));

  return <section className="grid gap-2" aria-label="Layers">
    <SectionLabel>Layers</SectionLabel>
    {GROUPS.map(group => {
      const rows = group.layers.filter(layer => byKey.has(layer) || counts.has(layer) || layer === 'observed_road_edges');
      return rows.length > 0 && <div key={group.title} role="group" aria-label={group.title}>
        <p className="text-2xs font-semibold text-surface-500">{group.title}</p>
        {rows.map(layer => {
          const item = byKey.get(layer), visible = workspace.layerVisible(layer), locked = preferences.locked.includes(layer), name = layerName(layer), picks = selectable.includes(layer);
          const target = layer !== DIMENSION_LAYER && layer !== 'boundary';
          return <div key={layer} className={cn('flex items-center gap-1 rounded-sm pl-1', current === layer && 'bg-brand-50')}>
            <i className="h-1 w-4 shrink-0 rounded-full" style={{ background: layer === DIMENSION_LAYER ? COLOURS.reference : layerStyle(layer).color }} />
            <span className={cn('min-w-0 flex-1 truncate text-sm', visible ? 'text-surface-800' : 'text-surface-400')}>{name} <span className="text-2xs text-surface-400">{item?.loading ? 'loading' : counts.get(layer) ?? ''}</span></span>
            {target && <IconToggle label={current === layer ? `New lines go to ${name}` : `Draw on ${name}`} on={current === layer} onClick={() => workspace.setLayer(layer)}><Pencil size={13} /></IconToggle>}
            <IconToggle label={picks ? `Stop limiting the selection to ${name}` : `Select only ${name}`} on={picks} onClick={() => filter(layer)}><Filter size={13} className={picks ? 'fill-current' : ''} /></IconToggle>
            <IconToggle label={locked ? `Unlock ${name}` : `Lock ${name}`} on={locked} onClick={() => workspace.toggleLock(layer)}>{locked ? <Lock size={13} /> : <LockOpen size={13} />}</IconToggle>
            {item ? <IconToggle label={visible ? `Hide ${name}` : `Show ${name}`} on={visible} onClick={() => toggleLayer(item.entry.name, !item.enabled)}>{visible ? <Eye size={13} /> : <EyeOff size={13} />}</IconToggle> : <span className="size-6" />}
          </div>;
        })}
      </div>;
    })}
    {selectable.length > 0 && <p className="text-2xs text-surface-500">Only {selectable.map(layerName).join(', ')} can be selected.</p>}

    {!!run?.sources.length && <div role="group" aria-label="References">
      <p className="text-2xs font-semibold text-surface-500">References, for snapping only</p>
      {run.sources.map(({ id, name }) => {
        const visible = !hidden.has(sourceLayer(id));
        return <div key={id} className="flex items-center gap-1 pl-1">
          <i className="h-1 w-4 shrink-0 rounded-full" style={{ background: COLOURS.reference }} />
          <span className="min-w-0 flex-1 truncate text-sm">{name}</span>
          <IconToggle label={visible ? `Hide ${name}` : `Show ${name}`} on={visible} onClick={() => workspace.showSource(id, !visible)}>{visible ? <Eye size={13} /> : <EyeOff size={13} />}</IconToggle>
        </div>;
      })}
    </div>}

    {others.length > 0 && <details>
      <summary className="cursor-pointer text-2xs font-semibold text-surface-500">Other layers of the run ({others.length}), read only</summary>
      {others.map(({ entry, enabled, loading, error }) => {
        const key = layerKey(entry.name);
        return <div key={entry.name} className="flex items-center gap-1 pl-1">
          <i className="h-1 w-4 shrink-0 rounded-full" style={{ background: layerStyle(key).color }} />
          <span className="min-w-0 flex-1 truncate text-sm" title={error}>{layerName(key)}{loading ? ', loading' : error ? ', failed' : ''}</span>
          <IconToggle label={enabled ? `Hide ${layerName(key)}` : `Show ${layerName(key)}`} on={enabled} onClick={() => toggleLayer(entry.name, !enabled)}>{enabled ? <Eye size={13} /> : <EyeOff size={13} />}</IconToggle>
        </div>;
      })}
    </details>}
  </section>;
}
