import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { minimumCurveRadius } from '../../lib/curves';
import type { DrawMode } from '../../lib/types';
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
    <Notice>{HINTS[drawMode]} Click the last placed point to finish and exit. A cyan ring marks a snap point.</Notice>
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
    <div className="flex flex-wrap items-center gap-2">
      <Button disabled={draft.length < (drawMode === 'arc' ? 3 : 2) || invalidRadius} onClick={() => dispatch({ type: 'finish-draft' })}>Finish line</Button>
      <Button variant="secondary" size="sm" disabled={!draft.length} onClick={() => dispatch({ type: 'undo-draft-point' })}>Remove last point</Button>
      <Button variant="secondary" size="sm" disabled={!draft.length} onClick={() => dispatch({ type: 'cancel-draft' })}>Cancel</Button>
      <span className="text-xs text-muted">{draft.length} {draft.length === 1 ? 'point' : 'points'} placed</span>
    </div>
  </div>;
}
