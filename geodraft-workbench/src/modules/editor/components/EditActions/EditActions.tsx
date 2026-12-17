import { culDeSacOwners } from '../../lib/cul-de-sac';
import { touchedLineIds } from '../../lib/document-ops';
import { Button, Hint } from '../../../../shared/ui';
import { countSelectedVertices } from '../../lib/document-ops';
import { useEditor } from '../../state/EditorProvider';

export function EditActions({ disabled }: { disabled: boolean }) {
  const { state, dispatch } = useEditor();
  const { selection, past, future } = state;
  const hasLines = selection.lineIds.length > 0 || Object.keys(selection.vertices).length > 0;
  const managed=culDeSacOwners(state.doc);
  const hasManaged=touchedLineIds(selection).some(id=>managed.has(id));
  const vertices = countSelectedVertices(selection);

  return <div className="grid grid-cols-2 gap-1.5">
    <Hint content="Undo (Ctrl+Z)">
      <Button variant="secondary" size="sm" disabled={disabled || !past.length} onClick={() => dispatch({ type: 'undo' })}>Undo</Button>
    </Hint>
    <Hint content="Redo (Ctrl+Y)">
      <Button variant="secondary" size="sm" disabled={disabled || !future.length} onClick={() => dispatch({ type: 'redo' })}>Redo</Button>
    </Hint>
    <Hint content="Add points so the selected line bends smoothly through its current points.">
      <Button variant="secondary" size="sm" disabled={disabled || !hasLines || (hasManaged&&!state.showVertexPoints)} onClick={() => dispatch({ type: 'smooth-selection' })}>
        Smooth curve
      </Button>
    </Hint>
    <Hint content="Delete the selected points, or the selected lines when no point is selected (Delete).">
      <Button variant="destructive" size="sm" disabled={disabled || !hasLines} onClick={() => dispatch({ type: 'delete-selection' })}>
        {vertices ? `Delete ${vertices} ${vertices === 1 ? 'point' : 'points'}` : 'Delete line'}
      </Button>
    </Hint>
  </div>;
}
