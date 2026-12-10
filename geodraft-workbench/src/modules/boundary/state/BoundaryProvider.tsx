import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { LngLat } from '../../../shared/types/geo';
import { baseInputOf, EMPTY_BASE, parseBasePoint, type BaseInput } from '../lib/base-point';
import { cornersError, formatCorners, tryParseCorners } from '../lib/corners';
import { drawnBoundary, type BoundaryInput } from '../lib/parse-boundary';

/** How the project area is given: as corners (typed, drawn on the map or taken from field data) or as an uploaded GeoJSON file. */
export type BoundaryMode = 'corners' | 'file';

/** A boundary built from corner text. Not named "drawn boundary": the engineer typed or edited these. */
const enteredBoundary = (text: string): BoundaryInput | null => {
  const corners = tryParseCorners(text);
  return corners ? { ...drawnBoundary(corners), name: 'Entered corners' } : null;
};

interface BoundaryContextValue {
  boundary: BoundaryInput | null;
  mode: BoundaryMode;
  /** The DA corner box as typed. A boundary drawn on the map or taken from field data fills it. */
  corners: string;
  /** What is wrong with the corner box, or an empty string while it is blank or valid. */
  cornersError: string;
  /** True while the engineer is placing corners on the map. */
  drawing: boolean;
  /** Counts requests to zoom the map to the boundary. The map layer acts when it changes. */
  fitRequest: number;
  /** Switch how the boundary is given. The boundary of the other way is dropped, so what is shown is what a run uses. */
  setMode(mode: BoundaryMode): void;
  /** Type into the corner box. Once it holds a usable area, that area is the boundary. */
  setCorners(text: string): void;
  fitBoundary(): void;
  setBoundary(boundary: BoundaryInput): void;
  clearBoundary(): void;
  startDrawing(): void;
  stopDrawing(): void;

  /** The base point fields as typed. */
  baseInput: BaseInput;
  /** The CAD base point (WGS84), or null when the fields are blank or wrong. */
  basePoint: LngLat | null;
  /** What is wrong with the base point fields, or an empty string. */
  baseError: string;
  /** True while the engineer is choosing the base point on the map. */
  picking: boolean;
  /** Counts requests to centre the map on the base point. The map layer acts when it changes. */
  centerRequest: number;
  setBaseInput(input: BaseInput): void;
  /** Fill the base point from the map or from a suggested location. Null clears it. */
  setBasePoint(point: LngLat | null): void;
  startPicking(): void;
  stopPicking(): void;
  centerOnBase(): void;
}

const BoundaryContext = createContext<BoundaryContextValue | null>(null);

export function BoundaryProvider({ children }: { children: ReactNode }) {
  const [boundary, setBoundaryState] = useState<BoundaryInput | null>(null);
  const [mode, setModeState] = useState<BoundaryMode>('corners');
  const [corners, setCornersState] = useState('');
  const [fitRequest, setFitRequest] = useState(0);
  const [drawing, setDrawing] = useState(false);
  const [baseInput, setBaseInput] = useState<BaseInput>(EMPTY_BASE);
  const [picking, setPicking] = useState(false);
  const [centerRequest, setCenterRequest] = useState(0);
  const { point: basePoint, error: baseError } = useMemo(() => parseBasePoint(baseInput), [baseInput]);

  const setBoundary = useCallback((next: BoundaryInput) => {
    setBoundaryState(next);
    setDrawing(false);
    // The mode follows where the boundary came from, and corners fill the box so they can be read and adjusted.
    if (next.source === 'file') {
      setModeState('file');
    } else {
      setModeState('corners');
      if (next.rings?.[0]) setCornersState(formatCorners(next.rings[0]));
    }
  }, []);
  const clearBoundary = useCallback(() => {
    setBoundaryState(null);
    setCornersState('');
  }, []);
  const setCorners = useCallback((text: string) => {
    setCornersState(text);
    setBoundaryState(enteredBoundary(text));
  }, []);
  const setMode = useCallback((next: BoundaryMode) => {
    setModeState(next);
    setDrawing(false);
    setBoundaryState(next === 'corners' ? enteredBoundary(corners) : null);
  }, [corners]);
  const fitBoundary = useCallback(() => setFitRequest(count => count + 1), []);
  // Both modes take the next map click, so starting one ends the other.
  const startDrawing = useCallback(() => { setDrawing(true); setPicking(false); }, []);
  const stopDrawing = useCallback(() => setDrawing(false), []);
  const startPicking = useCallback(() => { setPicking(true); setDrawing(false); }, []);
  const stopPicking = useCallback(() => setPicking(false), []);
  const setBasePoint = useCallback((point: LngLat | null) => setBaseInput(baseInputOf(point)), []);
  const centerOnBase = useCallback(() => setCenterRequest(count => count + 1), []);

  const cornersProblem = useMemo(() => cornersError(corners), [corners]);

  const value = useMemo(() => ({
    boundary, mode, corners, cornersError: cornersProblem, drawing, fitRequest,
    setMode, setCorners, fitBoundary, setBoundary, clearBoundary, startDrawing, stopDrawing,
    baseInput, basePoint, baseError, picking, centerRequest,
    setBaseInput, setBasePoint, startPicking, stopPicking, centerOnBase,
  }), [boundary, mode, corners, cornersProblem, drawing, fitRequest,
    setMode, setCorners, fitBoundary, setBoundary, clearBoundary, startDrawing, stopDrawing,
    baseInput, basePoint, baseError, picking, centerRequest, setBasePoint, startPicking, stopPicking, centerOnBase]);
  return <BoundaryContext.Provider value={value}>{children}</BoundaryContext.Provider>;
}

export function useBoundary() {
  const value = useContext(BoundaryContext);
  if (!value) throw new Error('useBoundary must be used inside BoundaryProvider.');
  return value;
}
