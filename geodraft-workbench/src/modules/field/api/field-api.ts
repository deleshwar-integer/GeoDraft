import type { FeatureCollection } from 'geojson';
import { requestJson } from '../../../shared/lib/http';
import type { ScanPreview } from '../lib/field-model';

export interface FieldScanReply {
  /** The saved scan, which an extraction cites as `plat_run.run_id`. */
  id: string;
  field_points: number;
  preview?: ScanPreview;
  errors: string[];
  /** Links the browser can fetch, by file name. */
  artifacts: Record<string, string>;
}

export interface FieldProgress {
  stage: string;
  /** Seconds since the engine began the scan. */
  elapsed?: number;
}

/** Upload a GeoPackage. `uploadId` lets `getFieldProgress` report on it while the engine works. */
export function uploadField(body: FormData, uploadId: string) {
  return requestJson<FieldScanReply>('/api/plats/upload', {
    method: 'POST',
    // No content type: the browser adds the multipart boundary.
    headers: { 'x-plat-upload-id': uploadId },
    body,
  });
}

export function getFieldProgress(uploadId: string) {
  return requestJson<FieldProgress>('/api/plats/progress/' + encodeURIComponent(uploadId));
}

/** The scan's field points and the road edges estimated from them. */
export function getFieldMap(url: string) {
  return requestJson<FeatureCollection>(url);
}
