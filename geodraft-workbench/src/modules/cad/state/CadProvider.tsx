import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { drawnBoundary, useBoundary } from '../../boundary';
import { drawingUnitOf, useField } from '../../field';
import { previewCrs, searchCrs, suggestCrs, type CadSettings, type CrsResult } from '../api/cad-api';
import { asDrawingUnit, AUTO_CRS, describePreview, isDrawingUnit, type DrawingUnit } from '../lib/cad-model';

export type CrsPreviewState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; lines: string[] }
  | { status: 'error'; message: string };

interface CadContextValue {
  /** "auto" or the code of the chosen coordinate system. */
  target: string;
  unit: DrawingUnit;
  /** Coordinate systems to choose from besides "automatic": suggestions for the location, or search results. */
  options: CrsResult[];
  query: string;
  searching: boolean;
  /** What the last search or suggestion lookup found, or how it failed. */
  note: string;
  /** How the boundary and base point land in the chosen system. Back to idle as soon as an input changes. */
  preview: CrsPreviewState;
  /** Why the preview cannot run yet, or an empty string. */
  previewBlocker: string;
  /** The settings an extraction sends. */
  settings: CadSettings;
  setQuery(query: string): void;
  setTarget(code: string): void;
  setUnit(unit: DrawingUnit): void;
  search(): Promise<void>;
  previewCoordinateSystem(): Promise<void>;
}

const CadContext = createContext<CadContextValue | null>(null);

/** What a finished preview was computed from. The preview shows only while all of it still holds. */
interface PreviewInputs {
  boundary: unknown;
  base: string;
  target: string;
  unit: DrawingUnit;
}

const sameInputs = (a: PreviewInputs, b: PreviewInputs) =>
  a.boundary === b.boundary && a.base === b.base && a.target === b.target && a.unit === b.unit;

const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

export function CadProvider({ children }: { children: ReactNode }) {
  const { boundary, basePoint, baseError } = useBoundary();
  const { scan, choice } = useField();
  const [target, setTargetState] = useState(AUTO_CRS);
  const [unit, setUnit] = useState<DrawingUnit>('auto');
  const [options, setOptions] = useState<CrsResult[]>([]);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [note, setNote] = useState('');
  const [result, setResult] = useState<{ inputs: PreviewInputs; state: CrsPreviewState } | null>(null);

  // Choosing a field location starts the CAD settings over for it: the survey's unit, and coordinate systems that cover it.
  useEffect(() => {
    const location = scan?.locations.find(item => item.key === choice);
    if (!scan || !location) return;
    const surveyUnit = asDrawingUnit(drawingUnitOf(scan.unit));
    setTargetState(AUTO_CRS);
    setUnit(surveyUnit);
    setOptions([]);
    setNote('Finding coordinate systems for the selected DA…');
    const controller = new AbortController();
    suggestCrs(drawnBoundary(location.ring).document, surveyUnit === 'auto' ? undefined : surveyUnit, controller.signal).then(
      results => {
        if (controller.signal.aborted) return;
        setOptions(results);
        setNote(results.length ? 'Choose a CRS here if you need to match an existing CAD drawing.' : '');
      },
      () => { if (!controller.signal.aborted) setNote('CRS suggestions unavailable. Search by name or code.'); },
    );
    return () => controller.abort();
  }, [scan, choice]);

  const setTarget = useCallback((code: string) => {
    setTargetState(code);
    // A system that states its unit sets the drawing unit, unless the engineer already chose one.
    const chosen = options.find(item => item.id === code);
    if (chosen) setUnit(current => current === 'auto' && isDrawingUnit(chosen.units) ? chosen.units : current);
  }, [options]);

  const search = useCallback(async () => {
    const term = query.trim();
    if (!term) {
      setNote('Enter a coordinate system name or code.');
      return;
    }
    setSearching(true);
    setNote('Searching coordinate systems…');
    try {
      const results = await searchCrs(term);
      // A system already chosen stays in the list even when this search does not list it.
      setOptions(previous => {
        const chosen = previous.find(item => item.id === target);
        return chosen && !results.some(item => item.id === chosen.id) ? [chosen, ...results] : results;
      });
      setNote(results.length ? 'Select the matching coordinate system from the results.' : 'No matching coordinate systems. Check the name or code.');
    } catch (error) {
      setNote(messageOf(error));
    } finally {
      setSearching(false);
    }
  }, [query, target]);

  const settings = useMemo<CadSettings>(() => ({ target_crs: target, drawing_unit: unit }), [target, unit]);
  const inputs: PreviewInputs = { boundary, base: basePoint?.join(',') ?? '', target, unit };
  const preview: CrsPreviewState = result && sameInputs(result.inputs, inputs) ? result.state : { status: 'idle' };
  const previewBlocker = !boundary ? 'Choose or draw the project boundary first.' : baseError ? 'Fix the CAD base point first.' : '';

  const previewCoordinateSystem = useCallback(async () => {
    if (!boundary || baseError) return;
    const asked: PreviewInputs = { boundary, base: basePoint?.join(',') ?? '', target, unit };
    setResult({ inputs: asked, state: { status: 'loading' } });
    try {
      const reply = await previewCrs({ boundary: boundary.document, basePoint, cad: { target_crs: target, drawing_unit: unit } });
      setResult({ inputs: asked, state: { status: 'ready', lines: describePreview(reply) } });
    } catch (error) {
      setResult({ inputs: asked, state: { status: 'error', message: messageOf(error) } });
    }
  }, [boundary, baseError, basePoint, target, unit]);

  const value = useMemo(() => ({
    target, unit, options, query, searching, note, preview, previewBlocker, settings,
    setQuery, setTarget, setUnit, search, previewCoordinateSystem,
  }), [target, unit, options, query, searching, note, preview, previewBlocker, settings, setTarget, search, previewCoordinateSystem]);
  return <CadContext.Provider value={value}>{children}</CadContext.Provider>;
}

export function useCad() {
  const value = useContext(CadContext);
  if (!value) throw new Error('useCad must be used inside CadProvider.');
  return value;
}
