import { selectedCulDeSac } from '../../lib/cul-de-sac';
import { pathLengthMeters } from '../../../../shared/lib/geo-math';
import { Notice } from '../../../../shared/ui';
import { countSelectedVertices, touchedLineIds } from '../../lib/document-ops';
import { countHandles, MAX_VERTEX_HANDLES } from '../../lib/handles';
import { LAYER_LABELS } from '../../lib/labels';
import { useEditor } from '../../state/EditorProvider';

const FEET_PER_METRE = 1 / 0.3048;

export function SelectionSummary() {
  const { state } = useEditor();
  const { doc, selection, tool } = state;
  const ids = touchedLineIds(selection).filter(id => doc.lines[id]);
  const vertices = countSelectedVertices(selection);

  if (!ids.length) {
    return <p className="text-sm text-muted">
      {tool === 'select' ? 'Click a visible road, BOC, or ROW line, then drag its points to reshape it.' : 'Nothing selected.'}
    </p>;
  }

  if(tool==='trace-edge') return <p className="text-sm text-muted">Redrawing an existing edge section. The rest of the outline and both connection points stay fixed until Finish.</p>;
  const culId=selectedCulDeSac(doc,ids);
  if(culId) return <p className="text-sm text-muted">Local edge editing: {countHandles(doc,selection,state.localControlCount)} square controls. Drag a square to reshape its nearby section; use more controls for finer adjustment.</p>;
  const tooMany = countHandles(doc, selection) > MAX_VERTEX_HANDLES;
  const line = ids.length === 1 ? doc.lines[ids[0]] : null;
  const metres = line ? pathLengthMeters(line.points) : 0;
  const name = line && String(line.properties.name ?? line.properties.road_id ?? '');

  return <div className="grid gap-1.5 text-sm">
    {line ? <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
      <dt className="text-muted">Layer</dt><dd>{LAYER_LABELS[line.layer]}</dd>
      {name && <><dt className="text-muted">Road</dt><dd className="break-words">{name}</dd></>}
      <dt className="text-muted">Points</dt><dd>{line.points.length}</dd>
      <dt className="text-muted">Length</dt><dd>{metres.toFixed(1)} m · {(metres * FEET_PER_METRE).toFixed(1)} ft</dd>
    </dl> : <p>{ids.length} lines selected</p>}
    {vertices > 0 && <p className="text-muted">{vertices} {vertices === 1 ? 'point' : 'points'} selected. Drag one to move them together.</p>}
    {tooMany && <Notice tone="warn">Too many points to edit at once. Select fewer lines, or zoom in and box-select a part.</Notice>}
  </div>;
}
