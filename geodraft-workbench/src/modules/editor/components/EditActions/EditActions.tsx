import { Copy, CopyPlus, FlipHorizontal2, RotateCw, Spline, Trash2, Waypoints } from 'lucide-react';
import { culDeSacOwners, selectedCulDeSac } from '../../lib/cul-de-sac';
import { countSelectedVertices, touchedLineIds } from '../../lib/document-ops';
import type { ReplicaMode } from '../../lib/replicate-line';
import { useEditor } from '../../state/EditorProvider';
import { IconButton } from '../IconButton';

/** What can be done with the selection. Nothing is shown while nothing is selected. */
export function EditActions({ disabled, redraws }: { disabled: boolean; redraws: boolean }) {
  const { state, dispatch } = useEditor(), { selection, doc, tool } = state;
  const ids = touchedLineIds(selection);
  if (!ids.length) return null;
  const managed = culDeSacOwners(doc), hasManaged = ids.some(id => managed.has(id)), vertices = countSelectedVertices(selection);
  const culId = selectedCulDeSac(doc, ids), selecting = tool === 'select', only = ids.length === 1 ? ids[0] : null, traced = only ?? culId;
  const replicate = (mode: ReplicaMode) => dispatch({ type: 'begin-replica', id: ids[0], mode });

  return <div role="group" aria-label="Selected line" className="grid auto-cols-fr grid-flow-col border-t border-edge pt-0.5">
    <IconButton label="Smooth curve" icon={Spline}
      disabled={disabled || (hasManaged && !state.showVertexPoints)} onClick={() => dispatch({ type: 'smooth-selection' })} />
    {selecting && redraws && traced && <IconButton label="Redraw selected edge" icon={Waypoints}
      disabled={disabled} onClick={() => dispatch({ type: 'begin-edge-trace', id: traced })} />}
    {selecting && only && !culId && <>
      <IconButton label="Copy" icon={Copy} disabled={disabled} onClick={() => replicate('copy')} />
      <IconButton label="Mirror" icon={FlipHorizontal2} disabled={disabled} onClick={() => replicate('mirror')} />
      <IconButton label="Rotate 180°" icon={RotateCw} disabled={disabled} onClick={() => replicate('rotate')} />
      <IconButton label="Replicate to 3 corners" icon={CopyPlus} disabled={disabled} onClick={() => replicate('intersection')} />
    </>}
    <IconButton label={vertices ? `Delete ${vertices} ${vertices === 1 ? 'point' : 'points'}` : 'Delete line'} keys="Delete" icon={Trash2} tone="danger"
      disabled={disabled} onClick={() => dispatch({ type: 'delete-selection' })} />
  </div>;
}
