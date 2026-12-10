import { useCallback, useEffect, useState } from 'react';

const STORAGE_KEY = 'geodraft_toolpanel_width';

/** Narrowest the tool column can be dragged to; below this the Extraction/Runs tabs stop fitting. */
export const TOOL_PANEL_MIN = 220;
/** The widest the column ever gets: the width it had before it became resizable, clamp(265px, 25vw, 360px). */
export const TOOL_PANEL_MAX_PX = 360;
const TOOL_PANEL_FLOOR_PX = 265;
const TOOL_PANEL_VW = 0.25;

/** Same rule as the CSS clamp in `TOOL_PANEL_COLUMNS`, for code that has to compare against a number. */
export function toolPanelMax(viewportWidth: number): number {
  return Math.min(TOOL_PANEL_MAX_PX, Math.max(TOOL_PANEL_FLOOR_PX, viewportWidth * TOOL_PANEL_VW));
}

export function clampToolPanelWidth(width: number, viewportWidth: number): number {
  return Math.round(Math.min(toolPanelMax(viewportWidth), Math.max(TOOL_PANEL_MIN, width)));
}

/** Grid columns for the tool column and the map. `--tool-w` is the engineer's chosen width; the min() caps it at the
 *  responsive maximum, so a width saved on a wide monitor can never overflow a narrow window. */
export const TOOL_PANEL_COLUMNS =
  'md:grid-cols-[min(var(--tool-w,360px),clamp(265px,25vw,360px))_minmax(0,1fr)]';

function readSaved(): number | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const value = raw === null ? NaN : Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null; // private mode
  }
}

/** The tool column's width. `null` means "as wide as allowed", which is how it opens until the engineer drags it. */
export function useToolPanelWidth() {
  const [width, setWidthState] = useState<number | null>(readSaved);

  const setWidth = useCallback((next: number | null) => {
    setWidthState(next);
    try {
      if (next === null) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, String(next));
    } catch { /* private mode */ }
  }, []);

  // A narrower window lowers the maximum; keep the stored value honest so dragging starts from what is shown.
  useEffect(() => {
    const onResize = () => {
      setWidthState(current => (current === null ? null : clampToolPanelWidth(current, window.innerWidth)));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return { width, setWidth };
}
