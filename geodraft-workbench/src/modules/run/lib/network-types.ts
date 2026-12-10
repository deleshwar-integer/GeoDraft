/** The street networks the engine can fetch, by the names it uses. */
export const NETWORK_TYPES = [
  { value: 'all', label: 'All mapped ways' },
  { value: 'all_public', label: 'Public ways' },
  { value: 'drive', label: 'Driving' },
  { value: 'drive_service', label: 'Driving and service roads' },
  { value: 'walk', label: 'Walking' },
  { value: 'bike', label: 'Cycling' },
] as const;

export type NetworkType = (typeof NETWORK_TYPES)[number]['value'];

export function isNetworkType(value: string): value is NetworkType {
  return NETWORK_TYPES.some(item => item.value === value);
}
