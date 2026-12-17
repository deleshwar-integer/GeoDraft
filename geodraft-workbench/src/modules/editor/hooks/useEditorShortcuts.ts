import { useEffect } from 'react';
import { isTyping } from '../lib/leaflet-helpers';
import { useEditor } from '../state/EditorProvider';
import { useLatest } from './useLatest';

/** Keyboard shortcuts for drawing and editing. They are ignored while a form field has focus. */
export function useEditorShortcuts(active: boolean) {
  const { state, dispatch } = useEditor();
  const latest = useLatest(state);

  useEffect(() => {
    if (!active) return;
    function onKey(event: KeyboardEvent) {
      if (isTyping(event.target)) return;
      const { draft, tool, selection } = latest.current;
      const modifier = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      const hasSelection = selection.lineIds.length > 0 || Object.keys(selection.vertices).length > 0;

      if(tool==='trace-edge'){
        if(modifier&&key==='y'){event.preventDefault();return;}
        if(event.key==='Enter'){event.preventDefault();dispatch({type:'finish-edge-trace'});return;}
        if(event.key==='Backspace'||(modifier&&key==='z')){event.preventDefault();dispatch({type:'trace-edge-undo'});return;}
      }
      if (modifier && key === 'z') {
        event.preventDefault();
        dispatch({ type: event.shiftKey ? 'redo' : draft.length ? 'undo-draft-point' : 'undo' });
      } else if (modifier && key === 'y') {
        event.preventDefault();
        dispatch({ type: 'redo' });
      } else if (event.key === 'Enter' && draft.length) {
        event.preventDefault();
        dispatch({ type: 'finish-draft' });
      } else if (event.key === 'Escape') {
        if (tool !== 'select') dispatch({ type: 'set-tool', tool: 'select' });
        else if (hasSelection) dispatch({ type: 'clear-selection' });
        else return;
        event.preventDefault();
      } else if (event.key === 'Backspace' && draft.length) {
        event.preventDefault();
        dispatch({ type: 'undo-draft-point' });
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && tool === 'select' && hasSelection) {
        event.preventDefault();
        dispatch({ type: 'delete-selection' });
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, dispatch, latest]);
}
