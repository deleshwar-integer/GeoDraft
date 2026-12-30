import type { LngLat } from '../../../shared/types/geo';
import type { ToolAccessReply, ToolAccessRequest } from '../../../../shared/settings/tool-access';
import { requestJson } from '../../../shared/lib/http';
import type { DrawingFrameData } from '../core/geo/drawing-frame';

export type Grade = 'verified' | 'usable' | 'weak' | 'rejected';
export type Severity = 'high' | 'medium' | 'low';

export interface ReferenceQuality {
  grade: Grade;
  reasons: string[];
  resolution_m: number | null;
  horizontal_accuracy_m: number | null;
  georeferencing: string;
  age_years: number | null;
  capture_date: string | null;
  edge_visibility?: number | null;
  shadow_fraction?: number;
  vegetation_fraction?: number;
  attribution?: string | null;
  licence?: string | null;
}

export interface ReferenceSource {
  id: string;
  name: string;
  kind: string;
  quality: ReferenceQuality;
  lines: { points: LngLat[]; road_id: string | number | null; side: string | null }[];
  points: ReferencePoint[];
}

export interface ReferencePoint { id: string; label: string; at: LngLat; kind: string }

/** What the engine knows about a run: its coordinates, the widths measured in the field, and the references. */
export interface RunDrafting {
  origin: LngLat;
  grid_angle: number;
  drawing: DrawingFrameData | null;
  boundary: LngLat[];
  verified_widths: { key: string; kind: 'modeled' | 'BOC' | 'ROW' | 'EOC'; width_m: number; at: LngLat; source: string }[];
  points: ReferencePoint[];
  sources: ReferenceSource[];
  conditions: Record<string, string>;
  strategies: Record<string, string>;
  usual_strategies: Record<string, string>;
  automatic_conditions: string[];
  settings: AnalysisSettings;
  limits: Record<string, [number, number]>;
}

export type AnalysisSettings = Record<string, number>;

export type LineChange = { line_id: string; points: LngLat[]; arcs: LngLat[][] | null } | { line_id: string; remove: true };

export interface Candidate {
  strategy: string;
  title: string;
  reason: string;
  evidence: string;
  valid: boolean;
  chosen: boolean;
  violations: string[];
  parameters: Record<string, unknown>;
  metrics: Record<string, number>;
  changes: LineChange[];
}

export interface Condition {
  id: string;
  type: string;
  title: string;
  severity: Severity;
  message: string;
  line_ids: string[];
  vertices: Record<string, number[]>;
  at: LngLat | null;
  measurements: Record<string, unknown>;
  evidence: string;
  usual_strategy: string;
  strategy: string;
  automatic: boolean;
  candidates: Candidate[];
  explanation: {
    condition: string;
    verified_width_m: number | null;
    strategy: string;
    displacement_m: number | null;
    end_move_m: number | null;
    width_change_m: number | null;
    fixed_anchors: number | null;
    reason: string;
    action: 'review' | 'manual';
  };
}

export interface AnalysisLine { id: string; layer: string; points: readonly LngLat[]; properties: Readonly<Record<string, unknown>> }
export interface AnalysisRequest {
  revision: number;
  lines: AnalysisLine[];
  settings?: AnalysisSettings;
  types?: string[];
  area?: [west: number, south: number, east: number, north: number];
}
export interface AnalysisReply { revision: number; conditions: Condition[]; summary: AnalysisSummary }
export interface AnalysisSummary {
  lines: number;
  roads: number;
  conditions: number;
  correctable: number;
  manual: number;
  by_type: Record<string, number>;
  by_severity: Partial<Record<Severity, number>>;
}

export type Decision = 'accepted' | 'rejected' | 'adjusted';
export interface Feedback {
  decision: Decision;
  condition: string;
  strategy: string;
  condition_id: string;
  operation?: string;
  note?: string;
  evidence: string;
  line_ids: string[];
  parameters: Record<string, unknown>;
  metrics: Record<string, unknown>;
  measurements: Record<string, unknown>;
  validation: Record<string, unknown>;
  source_quality?: Record<string, unknown>;
}
export interface FeedbackSummary {
  total: number;
  summary: { condition: string; strategy: string; accepted: number; rejected: number; adjusted: number; total: number; acceptance: number;
    largest_accepted_m: number | null; enough_to_review: boolean }[];
}

export interface NewReference {
  name: string;
  kind: 'survey' | 'reference' | 'derived';
  accuracy_m?: number;
  format: 'points' | 'geojson' | 'gpkg';
  data: unknown;
  crs?: string;
  layer?: string;
  licence?: string;
  approved: boolean;
}

/** Round trip of the drawing through a DXF file. It says whether the file is right, not whether the drawing is. */
export interface DxfCheck {
  passed: boolean;
  lines: number;
  matched: number;
  arcs_expected: number;
  arcs_found: number;
  dimensions: number;
  max_difference_m: number;
  tolerance_m: number;
  skipped_layers: string[];
  problems: string[];
  unit: string;
  crs: { id: string; name: string };
}

export interface BatchStatus {
  id: string;
  status: 'running' | 'finished' | 'cancelled';
  total: number;
  done: number;
  runs: { run: string; error: string | null; summary?: AnalysisSummary | null }[];
}

const JSON_HEADERS = { 'content-type': 'application/json' };
const post = <T>(path: string, body: unknown, signal?: AbortSignal) =>
  requestJson<T>(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body), signal });
const run = (id: string, task: string) => `/api/runs/${encodeURIComponent(id)}/drafting/${task}`;

export const getDraftingConfig = () => requestJson<{ enabled: boolean }>('/api/drafting/config');
export const getRunDrafting = (id: string) => requestJson<RunDrafting>(run(id, 'context'));
export const analyzeLines = (id: string, body: AnalysisRequest, signal?: AbortSignal) => post<AnalysisReply>(run(id, 'analyze'), body, signal);
export const addReference = (id: string, body: NewReference) => post<ReferenceSource>(run(id, 'references'), body);
export const removeReference = (id: string, reference: string) => post<{ removed: string }>(run(id, 'references/remove'), { id: reference });
export const sendFeedback = (id: string, body: Feedback) => post<unknown>(run(id, 'feedback'), body);
export const getFeedback = (id: string) => requestJson<FeedbackSummary>(run(id, 'feedback'));
export const verifyDxf = (id: string, body: { layers: unknown; drafting: unknown[] }) => post<DxfCheck>(run(id, 'verify-dxf'), body);

const TOOLS_URL = '/api/settings/drafting-tools';
export const getToolAccess = () => requestJson<ToolAccessReply>(TOOLS_URL);
export const saveToolAccess = (changes: ToolAccessRequest['changes']) => post<ToolAccessReply>(TOOLS_URL, { changes } satisfies ToolAccessRequest);

const batch = (id: string) => `/api/drafting/batch/${encodeURIComponent(id)}`;
export const startBatch = (body: { runs: string[]; settings?: AnalysisSettings; types?: string[] }) => post<BatchStatus>('/api/drafting/batch', body);
export const getBatch = (id: string) => requestJson<BatchStatus>(batch(id));
export const cancelBatch = (id: string) => post<BatchStatus>(`${batch(id)}/cancel`, {});
export const batchReportUrl = (id: string) => `${batch(id)}/report.csv`;
