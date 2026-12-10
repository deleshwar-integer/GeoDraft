import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { FeatureCollection } from 'geojson';
import { drawnBoundary, useBoundary } from '../../boundary';
import { getFieldMap, getFieldProgress, uploadField, type FieldProgress } from '../api/field-api';
import { buildLocations, coverageSummary, type FieldLocation, type FieldUnit } from '../lib/field-model';

export interface FieldMessage {
  text: string;
  tone: 'ok' | 'error';
}

/** A finished scan of a field GeoPackage. */
export interface FieldScan {
  /** The saved scan the engine reads when an extraction uses it. */
  id: string;
  unit: FieldUnit;
  /** Field points and estimated road edges, for the map. */
  map: FeatureCollection;
  locations: FieldLocation[];
}

export interface FieldInput {
  file: File;
  unit: FieldUnit;
  /** The GeoPackage layer to read. Blank when the file holds one layer. */
  layer: string;
}

/** The choice that leaves the field data out of the extraction. */
export const OWN_DA = 'own';

/** What an extraction takes from the scan. */
export interface FieldSelection {
  plat_run: { run_id: string; field_ids: number[] };
}

interface FieldContextValue {
  scan: FieldScan | null;
  busy: boolean;
  /** The engine's current stage while scanning, otherwise null. */
  progress: FieldProgress | null;
  message: FieldMessage | null;
  /** '' before a choice, OWN_DA, or the key of one of the scan's locations. */
  choice: string;
  /** What to send with the extraction, or null when the field data is not used. */
  selection: FieldSelection | null;
  /** True when a scan offers locations and the engineer has not yet chosen one or their own DA. */
  needsChoice: boolean;
  scanField(input: FieldInput): Promise<void>;
  clearScan(): void;
  /** Use a location of the scan: its area becomes the DA and its middle field point the CAD base point. */
  choose(key: string): void;
}

const FieldContext = createContext<FieldContextValue | null>(null);

const POLL_MS = 1200;

/** The engine accepts 32 MiB per upload, form fields included. */
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024 - 4096;

/** Random 32 hex characters: the engine's format for an upload ID. */
function newUploadId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function FieldProvider({ children }: { children: ReactNode }) {
  const { setBoundary, setBasePoint } = useBoundary();
  const [scan, setScan] = useState<FieldScan | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<FieldProgress | null>(null);
  const [message, setMessage] = useState<FieldMessage | null>(null);
  const [choice, setChoice] = useState('');
  const running = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const scanField = useCallback(async ({ file, unit, layer }: FieldInput) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProgress({ stage: 'waiting' });
    setMessage(null);

    const uploadId = newUploadId();
    let waiting = true;
    // The upload answers once, at the end. Meanwhile the engine's stage comes from its progress endpoint.
    void (async () => {
      while (waiting) {
        try {
          const state = await getFieldProgress(uploadId);
          if (waiting && mounted.current) setProgress(state);
        } catch {
          // A missed poll changes nothing: the upload's own reply is what decides the outcome.
        }
        await new Promise(resolve => setTimeout(resolve, POLL_MS));
      }
    })();

    try {
      if (file.size > MAX_UPLOAD_BYTES) throw new Error('Choose a GeoPackage of 32 MiB or less.');
      const form = new FormData();
      form.append('field', file);
      form.append('field_unit', unit);
      if (layer.trim()) form.append('layer', layer.trim());
      const reply = await uploadField(form, uploadId);
      const mapUrl = reply.artifacts['map.geojson'];
      if (!mapUrl) throw new Error('The scan finished without a map. Check the GeoPackage and try again.');
      const map = await getFieldMap(mapUrl);
      if (!mounted.current) return;
      const summary = reply.preview ? coverageSummary(reply.field_points, reply.preview) : '';
      setScan({ id: reply.id, unit, map, locations: buildLocations(map) });
      setChoice('');
      setMessage({
        tone: 'ok',
        text: [`${reply.field_points} field points read from the GeoPackage.`, summary, ...reply.errors].filter(Boolean).join('\n'),
      });
    } catch (error) {
      if (mounted.current) setMessage({ tone: 'error', text: error instanceof Error ? error.message : String(error) });
    } finally {
      waiting = false;
      running.current = false;
      if (mounted.current) {
        setBusy(false);
        setProgress(null);
      }
    }
  }, []);

  const clearScan = useCallback(() => {
    setScan(null);
    setChoice('');
    setMessage(null);
  }, []);

  const choose = useCallback((key: string) => {
    setChoice(key);
    const location = scan?.locations.find(item => item.key === key);
    if (!location) return;
    setBoundary({ ...drawnBoundary(location.ring), source: 'field', name: location.label });
    setBasePoint(location.anchor);
  }, [scan, setBoundary, setBasePoint]);

  const selection = useMemo<FieldSelection | null>(() => {
    const location = scan?.locations.find(item => item.key === choice);
    return scan && location
      ? { plat_run: { run_id: scan.id, field_ids: location.ids } }
      : null;
  }, [scan, choice]);

  const value = useMemo(() => ({
    scan, busy, progress, message, choice, selection,
    needsChoice: Boolean(scan?.locations.length) && choice === '',
    scanField, clearScan, choose,
  }), [scan, busy, progress, message, choice, selection, scanField, clearScan, choose]);
  return <FieldContext.Provider value={value}>{children}</FieldContext.Provider>;
}

export function useField() {
  const value = useContext(FieldContext);
  if (!value) throw new Error('useField must be used inside FieldProvider.');
  return value;
}
