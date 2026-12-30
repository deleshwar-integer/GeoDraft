import { useCallback, useEffect, useState } from 'react';

const STORAGE_KEYS = { forms: 'geodraft_toolpanel_width', tools: 'geodraft_toolpanel_width_tools' };
/** Edit and Drafting show tools, which need less width than the forms of the other steps. The map gets the rest. */
export type ToolPanelKind = keyof typeof STORAGE_KEYS;
/** How wide the column of tools opens: the five tabs of the drafting inspector just fit. */
export const TOOLS_WIDTH = 272;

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

/** The width the column has until the engineer drags it. */
export const defaultToolPanelWidth = (kind: ToolPanelKind, viewportWidth: number) =>
  kind === 'tools' ? clampToolPanelWidth(TOOLS_WIDTH, viewportWidth) : Math.round(toolPanelMax(viewportWidth));

function readSaved(kind: ToolPanelKind): number | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS[kind]);
    const value = raw === null ? NaN : Number(raw);
    return Number.isFinite(value) ? value : null;
  } catch {
    return null; // private mode
  }
}

/** The tool column's width, kept for each kind of step. `null` means its default, until the engineer drags it. */
export function useToolPanelWidth(kind: ToolPanelKind) {
  const [widths, setWidths] = useState(() => ({ forms: readSaved('forms'), tools: readSaved('tools') }));

  const setWidth = useCallback((next: number | null) => {
    setWidths(current => ({ ...current, [kind]: next }));
    try {
      if (next === null) localStorage.removeItem(STORAGE_KEYS[kind]);
      else localStorage.setItem(STORAGE_KEYS[kind], String(next));
    } catch { /* private mode */ }
  }, [kind]);

  // A narrower window lowers the maximum; keep the stored value honest so dragging starts from what is shown.
  useEffect(() => {
    const onResize = () => {
      const fit = (width: number | null) => width === null ? null : clampToolPanelWidth(width, window.innerWidth);
      setWidths(({ forms, tools }) => ({ forms: fit(forms), tools: fit(tools) }));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return { width: widths[kind], setWidth };
}
