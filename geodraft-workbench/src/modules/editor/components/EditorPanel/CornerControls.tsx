import { Button, Field, Input, Notice } from '../../../../shared/ui';
import { fitCorner } from '../../lib/corner-fit';
import { useEditor } from '../../state/EditorProvider';

export function CornerControls() {
  const { state: { doc, cornerPicks, cornerRadiusFt }, dispatch } = useEditor();
  const fit = fitCorner(doc, cornerPicks, cornerRadiusFt);
  const setRadius = (radius: string) => dispatch({ type: 'corner-radius', radius });
  return <div className="grid gap-2">
    <Notice>{cornerPicks.length === 0 ? 'Click the first edge near its desired join point.'
      : cornerPicks.length === 1 ? 'Click the other leg of the corner on the same layer.'
      : fit ? 'Check both joints in the preview, then apply.'
      : 'Pick adjacent legs on one line or the end segments of two lines on the same layer.'}</Notice>
    {fit && <>
      <div role="group" aria-label="Radius presets" className="flex flex-wrap gap-1.5">
        {['', '40', '60'].map(radius => <Button key={radius} size="sm" variant="secondary"
          pressed={cornerRadiusFt === radius} disabled={Number(radius) > fit.maxFt}
          onClick={() => setRadius(radius)}>{radius ? `R ${radius} ft` : `Auto ${fit.autoFt.toFixed(1)} ft`}</Button>)}
      </div>
      <Field label="Radius (ft)">
        <Input type="number" min="0" max={fit.maxFt} step="any" value={cornerRadiusFt}
          placeholder={fit.autoFt.toFixed(2)} onChange={event => setRadius(event.target.value)} />
      </Field>
      {!fit.apply && <Notice tone="warn">Use a positive radius up to {fit.maxFt.toFixed(2)} ft for these legs.</Notice>}
      <Button size="sm" disabled={!fit.apply} onClick={() => dispatch({ type: 'apply-corner' })}>Apply corner</Button>
    </>}
  </div>;
}
