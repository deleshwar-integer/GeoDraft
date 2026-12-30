import { Button, Switch } from '../../../../shared/ui';
import { useEditor } from '../../state/EditorProvider';
import { declineRow, setRowDetect, useRowDetect } from '../../state/row-detect';

/** Watches BOC edits and asks before the ROW follows them. Off, the BOC to ROW tool does the same by hand. */
export function RowDetectCard() {
  const { state: { doc }, dispatch } = useEditor(), { on, suggestion } = useRowDetect();
  return <section className="grid gap-2" aria-label="ROW follows BOC edits">
    <label className="flex cursor-pointer items-center justify-between gap-2 text-sm">
      Detect BOC edits for ROW
      <Switch checked={on} onCheckedChange={setRowDetect} />
    </label>
    {suggestion && <div role="status" className="grid gap-2 rounded-md border border-brand-500 p-2 text-sm">
      <p className="font-semibold">BOC edited. Change the ROW too?</p>
      <ul className="grid gap-1 text-muted">
        {suggestion.changed.map(id => {
          const [from, to] = suggestion.gaps[id].map(gap => gap.toFixed(2));
          return <li key={id}>{doc.lines[id].properties.source_line_ids ? 'Cul-de-sac' : 'Corner'} {id}: {from === to ? `${from} ft` : `${from} ft and ${to} ft, each road its own`}</li>;
        })}
      </ul>
      <p className="text-muted">The cyan lines on the map show the new ROW, at the gap each road has now.</p>
      <div className="flex gap-1.5">
        <Button size="sm" className="flex-1" onClick={() => dispatch({ type: 'apply-row-all', ids: suggestion.changed })}>Update ROW</Button>
        <Button size="sm" variant="secondary" onClick={() => declineRow(doc, suggestion.changed)}>Not now</Button>
      </div>
    </div>}
  </section>;
}
