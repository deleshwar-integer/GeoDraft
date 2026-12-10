import type { EditableLayerId } from './types';

export const LAYER_LABELS: Record<EditableLayerId, string> = {
  road_left_edges: 'Left road edge',
  road_right_edges: 'Right road edge',
  road_centerlines: 'Road centerline',
  observed_road_edges: 'Manual road edge',
  plat_boc_edges: 'Back of curb (BOC)',
  plat_row_edges: 'Right of way (ROW)',
  plat_eoc_edges: 'EOC edge',
  plat_boc_centerlines: 'BOC centerline',
};
