import { useState } from 'react';
import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { curveRadiusFt, savedCurves } from '../../lib/saved-curves';
import { minimumCurveRadius } from '../../lib/curves';
import { useEditor } from '../../state/EditorProvider';

function RadiusControl({ id, slot, current, minimum }: { id: string; slot: number; current: number | null; minimum: number }) {
  const { dispatch } = useEditor();
  const [radius, setRadius] = useState(current?.toFixed(3) ?? '');
  const value = Number(radius);
  const valid = radius.trim() !== '' && Number.isFinite(value) && value >= minimum && value > 0;
  return <div className="grid gap-2">
    <Field label="Curve radius (ft)">
      <Input type="number" min={minimum} step="any" value={radius} onChange={e => setRadius(e.target.value)} />
    </Field>
    {!valid && <Notice tone="warn">Radius must be at least {minimum.toFixed(3)} ft for these endpoints.</Notice>}
    <Button size="sm" disabled={!valid} onClick={() => dispatch({type:'edit-saved-curve', id, slot, change:{radiusFt:value}})}>Apply radius</Button>
  </div>;
}
export function SavedCurveControls({ id }: { id: string }) {
  const { state: { doc } } = useEditor();
  const line = doc.lines[id];
  if (!line) return null;
  const curves = savedCurves(line);
  if (!curves.length) return null;
  return <div className="grid gap-3">
    <Notice>Edit saved curve: drag the green square to adjust the bend. Black endpoints snap to nearby lines. Radius changes keep both endpoints fixed; check tangent alignment after applying.</Notice>
    {curves.map(curve => <RadiusControl key={`${id}:${curve.slot}:${curve.points.map(p => p.join(',')).join(';')}`}
      id={id} slot={curve.slot} current={curveRadiusFt(curve.points)}
      minimum={minimumCurveRadius([curve.points[0], curve.points.at(-1)!]) / 0.3048} />)}
  </div>;
}
