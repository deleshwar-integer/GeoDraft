import { useCulDeSacTool } from '../../hooks/useCulDeSacTool';
import '../../styles/editor-handles.css';
import { useReplicaTool } from '../../hooks/useReplicaTool';
import { useDrawTool } from '../../hooks/useDrawTool';
import { useEditableLines } from '../../hooks/useEditableLines';
import { useEditorShortcuts } from '../../hooks/useEditorShortcuts';
import { useMapGestures } from '../../hooks/useMapGestures';
import { useVertexHandles } from '../../hooks/useVertexHandles';
import { useVisibleLayers } from '../../hooks/useVisibleLayers';

interface EditorLayerProps {
  /** When false the road lines stay on the map but clicks, handles, drawing and shortcuts are switched off. */
  active: boolean;
}

/** Map layer that shows the road lines and lets the engineer reshape, cut and draw them. Place it inside MapCanvas. */
export function EditorLayer({ active }: EditorLayerProps) {
  const visible = useVisibleLayers();
  const lines = useEditableLines(visible, active);
  useVertexHandles(lines, visible, active);
  useDrawTool(visible, active);
  useCulDeSacTool(visible, active);
  useReplicaTool(visible, active);
  useMapGestures(visible, active);
  useEditorShortcuts(active);
  return null;
}
