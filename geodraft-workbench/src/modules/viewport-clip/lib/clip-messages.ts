import type { Bounds } from '../../../shared/types/geo';

/**
 * Everything the page and the clipping worker say to each other. `geometry` numbers the loaded roads and `id` the
 * request, so an answer about older roads or an older view is recognised.
 */
export type ClipRequest =
  /** Keep these packed segments [x1, y1, x2, y2, ...] until the next load or release. The buffer is transferred. */
  | { type: 'load'; geometry: number; segments: Float64Array<ArrayBuffer> }
  | { type: 'clip'; id: number; geometry: number; bounds: Bounds }
  | { type: 'release' };

export type ClipReply =
  | { type: 'ready'; engine: string }
  | { type: 'clipped'; id: number; geometry: number; segments: Float64Array<ArrayBuffer>; ms: number }
  | { type: 'failed'; id: number; reason: string };
