import { useRun } from '../../run';
import { selectedCulDeSac } from '../lib/cul-de-sac';
import { touchedLineIds } from '../lib/document-ops';
import { activeRoadTool, type RoadToolName } from '../lib/road-tools';
import { isBoc } from '../lib/row-offset';
import type { DrawMode, EditorTool } from '../lib/types';
import { useEditor } from '../state/EditorProvider';

/** Tools that only have to be switched to. The others start with the selected line. */
const PLAIN: Partial<Record<RoadToolName, EditorTool>> = {
  ROADSELECT: 'select', ROADCUT: 'cut', ROADCULDESAC: 'cul-de-sac', ROADCORNER: 'corner', ROADSHIFT: 'road-shift',
};
const DRAW_MODES: Partial<Record<RoadToolName, DrawMode>> = { ROADLINE: 'straight', ROADARC: 'arc' };

/** The road editing tool in use, whether there are lines to use one on, and how to change to another. */
export function useRoadTool() {
  const { runId } = useRun(), { state, dispatch } = useEditor();

  function choose(name: RoadToolName) {
    const mode = DRAW_MODES[name], tool = PLAIN[name];
    if (tool) dispatch({ type: 'set-tool', tool });
    else if (mode) {
      if (state.tool === 'draw' && state.drawMode === mode) return;
      dispatch({ type: 'set-tool', tool: 'draw' });
      dispatch({ type: 'set-draw-mode', mode });
    } else {
      const ids = touchedLineIds(state.selection), culDeSac = selectedCulDeSac(state.doc, ids), only = ids.length === 1 ? ids[0] : null;
      if (name === 'ROADOUTLINE') {
        const id = only ?? culDeSac;
        dispatch(id ? { type: 'begin-edge-trace', id } : { type: 'set-tool', tool: 'trace-edge' });
      } else {
        const id = culDeSac ?? (only && isBoc(state.doc.lines[only]?.layer ?? '') ? only : null);
        dispatch(id ? { type: 'begin-row-offset', id } : { type: 'set-tool', tool: 'row-offset' });
      }
    }
  }

  return { active: activeRoadTool(state.tool, state.drawMode), ready: !!runId && state.doc.layers.length > 0, choose };
}
