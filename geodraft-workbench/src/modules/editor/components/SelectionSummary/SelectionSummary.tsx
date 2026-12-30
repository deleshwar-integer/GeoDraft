import { selectedCulDeSac } from '../../lib/cul-de-sac';
import { pathLengthMeters } from '../../../../shared/lib/geo-math';
import { Notice } from '../../../../shared/ui';
import { countSelectedVertices, touchedLineIds } from '../../lib/document-ops';
import { countHandles, MAX_VERTEX_HANDLES } from '../../lib/handles';
import { LAYER_LABELS } from '../../lib/labels';
import { useEditor } from '../../state/EditorProvider';

const FEET_PER_METRE = 1 / 0.3048;

/** What is selected, in one line. */
export function SelectionSummary() {
  const { state } = useEditor();
  const { doc, selection, tool } = state;
  const ids = touchedLineIds(selection).filter(id => doc.lines[id]);
  const vertices = countSelectedVertices(selection);

  if (!ids.length) return null;

  if(tool==='trace-edge') return <p className="text-sm text-muted">Redrawing an existing edge section. The rest of the outline and both connection points stay fixed until Finish.</p>;
  const culId=selectedCulDeSac(doc,ids);
  if(culId) return <p className="text-sm text-muted">Cul-de-sac · {countHandles(doc,selection,state.localControlCount)} square controls</p>;
  const tooMany = countHandles(doc, selection) > MAX_VERTEX_HANDLES;
  const line = ids.length === 1 ? doc.lines[ids[0]] : null;
  const metres = line ? pathLengthMeters(line.points) : 0;
  const name = line && String(line.properties.name ?? line.properties.road_id ?? '');

  const facts = line
    ? [/\((.+)\)/.exec(LAYER_LABELS[line.layer])?.[1] ?? LAYER_LABELS[line.layer], name, `${line.points.length} pts`, `${metres.toFixed(1)} m`, `${(metres * FEET_PER_METRE).toFixed(1)} ft`]
    : [`${ids.length} lines`];
  if (vertices) facts.push(`${vertices} ${vertices === 1 ? 'point' : 'points'} selected`);
  return <div className="grid gap-1.5">
    <p className="px-1 text-xs text-muted">{facts.filter(Boolean).join(' · ')}</p>
    {tooMany && <Notice tone="warn">Too many points to edit at once. Select fewer lines, or zoom in and box-select a part.</Notice>}
  </div>;
}
