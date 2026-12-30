import { Undo2, X } from 'lucide-react';
import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { minimumCurveRadius } from '../../lib/curves';
import type { DrawMode } from '../../lib/types';
import { IconButton } from '../IconButton';
import { useEditor } from '../../state/EditorProvider';

const HINTS: Record<DrawMode, string> = {
  radius: 'Click the start and end. Set the radius, flip the bend if needed, then finish.',
  straight: 'Click each corner. Enter or double-click finishes the line.',
  smooth: 'Click along the edge. The line bends smoothly through every click. Enter or double-click finishes it.',
  arc: 'Click the start, a point on the curve, then the end. The arc closes itself on the third click.',
};

export function DrawControls() {
  const { state, dispatch } = useEditor();
  const { drawMode, draft, radiusCurve } = state;
  const minimum = minimumCurveRadius(draft);
  const radius = Number(radiusCurve.radius);
  const invalidRadius = drawMode === 'radius' && radiusCurve.radius !== ''
    && (!Number.isFinite(radius) || radius <= 0 || radius < minimum);

  return <div className="grid gap-2">
    <Notice>{HINTS[drawMode]}</Notice>
    {drawMode === 'radius' && <>
      <Field label="Radius (m)">
        <Input type="number" min={minimum || 0} step="any" value={radiusCurve.radius}
          placeholder={minimum ? (Math.ceil(minimum * 100) / 100).toFixed(2) : 'Auto'}
          onChange={event => dispatch({ type: 'set-radius-curve', options: { ...radiusCurve, radius: event.target.value } })} />
      </Field>
      {invalidRadius && <Notice tone="warn">Radius must be positive and at least half the distance between the endpoints.</Notice>}
      <Button variant="secondary" size="sm" onClick={() => dispatch({
        type: 'set-radius-curve', options: { ...radiusCurve, side: radiusCurve.side === 1 ? -1 : 1 },
      })}>Flip bend</Button>
    </>}
    <div className="flex items-center gap-1">
      <Button size="sm" className="flex-1" disabled={draft.length < (drawMode === 'arc' ? 3 : 2) || invalidRadius} onClick={() => dispatch({ type: 'finish-draft' })}>Finish line</Button>
      <IconButton className="w-[24px]" label="Remove last point" keys="Right-click" icon={Undo2} disabled={!draft.length} onClick={() => dispatch({ type: 'undo-draft-point' })} />
      <IconButton className="w-[24px]" label="Cancel" keys="Esc" icon={X} disabled={!draft.length} onClick={() => dispatch({ type: 'cancel-draft' })} />
      <span role="status" className="sr-only">{draft.length} {draft.length === 1 ? 'point' : 'points'} placed</span>
    </div>
  </div>;
}
