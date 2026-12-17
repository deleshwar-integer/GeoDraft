import { isBoc } from '../../lib/row-offset';
import { Circle, Minus, MousePointer2, Move, Scissors, Spline } from 'lucide-react';
import { Button, Hint } from '../../../../shared/ui';
import { selectedCulDeSac } from '../../lib/cul-de-sac';
import { touchedLineIds } from '../../lib/document-ops';
import type { DrawMode } from '../../lib/types';
import { useEditor } from '../../state/EditorProvider';

const DRAW_TOOLS = [
  { mode: 'straight', label: 'Line', hint: 'Draw straight segments', Icon: Minus },
  { mode: 'arc', label: 'Arc', hint: 'Draw an arc through three points', Icon: Circle },
] satisfies { mode: DrawMode; label: string; hint: string; Icon: typeof Minus }[];

export function ToolModeSwitch({ disabled }: { disabled: boolean }) {
  const { state, dispatch } = useEditor();
  return <div role="group" aria-label="Edit tool" className="flex flex-wrap gap-1.5">
    <Hint content="Select a line and drag its points. ROW, BOC and EOC points slide along their direction. Use Shift road section to displace centerline, BOC and ROW together">
      <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool === 'select'}
        onClick={() => dispatch({ type: 'set-tool', tool: 'select' })}>
        <MousePointer2 size={16} aria-hidden /> Select
      </Button>
    </Hint>
    <Hint content="Redraw an existing edge by clicking points along the curb">
      <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool==='trace-edge'}
        onClick={()=>{
          const ids=touchedLineIds(state.selection);
          const id=ids.length===1?ids[0]:selectedCulDeSac(state.doc,ids);
          dispatch(id?{type:'begin-edge-trace',id}:{type:'set-tool',tool:'trace-edge'});
        }}>Edit outline</Button>
    </Hint>
    {DRAW_TOOLS.map(({ mode, label, hint, Icon }) =>
      <Hint key={mode} content={hint}>
        <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool === 'draw' && state.drawMode === mode}
          onClick={() => {
            if (state.tool === 'draw' && state.drawMode === mode) return;
            dispatch({ type: 'set-tool', tool: 'draw' });
            dispatch({ type: 'set-draw-mode', mode });
          }}>
          <Icon size={16} aria-hidden /> {label}
        </Button>
      </Hint>
    )}
    <Hint content="Remove the part of a line between two clicks">
      <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool === 'cut'}
        onClick={() => dispatch({ type: 'set-tool', tool: 'cut' })}>
        <Scissors size={16} aria-hidden /> Cut
      </Button>
    </Hint>
    <Hint content="Fit a cul-de-sac bulb to two road edges and three boundary points">
      <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool === 'cul-de-sac'}
        onClick={() => dispatch({type:'set-tool',tool:'cul-de-sac'})}>
        <Circle size={16} aria-hidden /> Cul-de-sac
      </Button>
    </Hint>
    <Hint content="Fit a tangent arc between two road edges">
      <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool === 'corner'}
        onClick={() => dispatch({ type: 'set-tool', tool: 'corner' })}>
        <Spline size={16} aria-hidden /> Corner Fit
      </Button>
    </Hint>
    <Hint content="Apply the edited BOC shape to ROW at a checked perpendicular offset">
      <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool==='row-offset'}
        onClick={() => {
          const ids=touchedLineIds(state.selection);
          const source=selectedCulDeSac(state.doc,ids) ?? (ids.length===1&&isBoc(state.doc.lines[ids[0]]?.layer??'')?ids[0]:null);
          dispatch(source?{type:'begin-row-offset',id:source}:{type:'set-tool',tool:'row-offset'});
        }}>BOC to ROW</Button>
    </Hint>
    <Hint content="Move the linked road edges and centerline together">
      <Button variant="secondary" size="sm" disabled={disabled} pressed={state.tool === 'road-shift'}
        onClick={() => dispatch({ type: 'set-tool', tool: 'road-shift' })}>
        <Move size={16} aria-hidden /> Shift road section
      </Button>
    </Hint>
  </div>;
}
