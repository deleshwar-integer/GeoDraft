import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { rowForAllCurves, type AllCurvesResult } from '../lib/row-for-all-curves';
import type { EditorDocument } from '../lib/types';
import { useEditor } from './EditorProvider';

const STORAGE_KEY = 'geodraft-row-detect';
/** Long enough for an edit to be drawn, and for several quick ones to be looked at once. */
const SETTLE_MS = 400;

interface RowDetect {
  /** Whether BOC edits are watched at all. Kept in the browser. */
  on: boolean;
  /** Curves the engineer said no to, in the shape they had then. A new edit asks again. */
  declined: ReadonlySet<string>;
}

function readOn() {
  try { return localStorage.getItem(STORAGE_KEY) !== 'off'; } catch { return true; }
}

let current: RowDetect = { on: readOn(), declined: new Set() };
const listeners = new Set<() => void>();
function change(next: Partial<RowDetect>) {
  current = { ...current, ...next };
  listeners.forEach(listener => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function setRowDetect(on: boolean) {
  try { localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off'); } catch { /* private mode */ }
  change({ on, declined: new Set() });
}

const shapeKey = (doc: EditorDocument, id: string) => `${id}:${doc.lines[id].points.join(' ')}`;
export const declineRow = (doc: EditorDocument, ids: readonly string[]) =>
  change({ declined: new Set([...current.declined, ...ids.map(id => shapeKey(doc, id))]) });

/** The panel and the map ask for the same drawing, so it is worked out once. */
let latest: { doc: EditorDocument; declined: ReadonlySet<string>; result: AllCurvesResult } | null = null;
function suggest(doc: EditorDocument, declined: ReadonlySet<string>) {
  if (latest?.doc !== doc || latest.declined !== declined)
    latest = { doc, declined, result: rowForAllCurves(doc, id => !declined.has(shapeKey(doc, id))) };
  return latest.result;
}

/** ROW changes that would follow the BOC edits, or null while there is nothing to ask. Nothing is changed by looking. */
export function useRowDetect(): { on: boolean; suggestion: AllCurvesResult | null } {
  const { state: { doc, tool } } = useEditor();
  const { on, declined } = useSyncExternalStore(subscribe, () => current);
  const [settled, setSettled] = useState<EditorDocument | null>(null);
  useEffect(() => {
    if (!on) return;
    const timer = setTimeout(() => setSettled(doc), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [on, doc]);
  const ready = on && tool === 'select' && settled === doc;
  const suggestion = useMemo(() => ready ? suggest(doc, declined) : null, [ready, doc, declined]);
  return { on, suggestion: suggestion?.changed.length ? suggestion : null };
}
