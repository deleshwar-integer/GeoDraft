import { layerKey } from './layer-catalog';

interface LoadingLayer {
  entry: { name: string; label: string };
  enabled: boolean;
  loading: boolean;
}

/**
 * What the map says while switched-on layers are still on their way, or null when nothing is loading.
 * Parcel lines are rebuilt by the engine (trimmed at ROW) on every open, which takes seconds on a large DA,
 * so they get their own wording instead of a generic one.
 */
export function loadingMessage(layers: readonly LoadingLayer[]): string | null {
  const pending = layers.filter(layer => layer.enabled && layer.loading);
  if (pending.length === 0) return null;
  const parcels = pending.some(layer => layerKey(layer.entry.name) === 'parcels');
  const others = pending.filter(layer => layerKey(layer.entry.name) !== 'parcels');
  if (parcels && others.length === 0) return 'Drawing parcel lines: trimming them at ROW…';
  if (parcels) return `Drawing parcel lines: trimming them at ROW, and loading ${others.length} more layer${others.length === 1 ? '' : 's'}…`;
  return pending.length === 1 ? `Loading ${pending[0].entry.label}…` : `Loading ${pending.length} map layers…`;
}
