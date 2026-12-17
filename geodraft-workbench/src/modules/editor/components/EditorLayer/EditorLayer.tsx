import { useRowOffsetPreview } from '../../hooks/useRowOffsetPreview';
import { useSavedCurveHandles } from '../../hooks/useSavedCurveHandles';
import { useCornerPreview } from '../../hooks/useCornerPreview';
import { useEffect, useState } from 'react';
import { LineIndex } from '../../lib/line-index';
import { useCulDeSacTool } from '../../hooks/useCulDeSacTool';
import { useEditorMapControls } from '../../hooks/useEditorMapControls';
import { useEdgeTrace } from '../../hooks/useEdgeTrace';
import { useLocalEdgeHandles } from '../../hooks/useLocalEdgeHandles';
import '../../styles/editor-handles.css';
import { useReplicaTool } from '../../hooks/useReplicaTool';
import { useRoadShift } from '../../hooks/useRoadShift';
import { useDrawTool } from '../../hooks/useDrawTool';
import { useEditableLines } from '../../hooks/useEditableLines';
import { useEditorShortcuts } from '../../hooks/useEditorShortcuts';
import { useMapGestures } from '../../hooks/useMapGestures';
import { useVertexHandles } from '../../hooks/useVertexHandles';
import { useVisibleLayers } from '../../hooks/useVisibleLayers';
import { useEditor } from '../../state/EditorProvider';

/** Long enough for an edit to be drawn first, short enough to be done before the next search. */
const INDEX_DELAY_MS = 100;

interface EditorLayerProps {
  /** When false the road lines stay on the map but clicks, handles, drawing and shortcuts are switched off. */
  active: boolean;
}

/** Map layer that shows the road lines and lets the engineer reshape, cut and draw them. Place it inside MapCanvas. */
export function EditorLayer({ active }: EditorLayerProps) {
  const visible = useVisibleLayers();
  const { state: { doc } } = useEditor();
  const [index] = useState(() => new LineIndex());
  // Following every change here spares the first drop from building the index, and lets go of a drawing that was closed.
  useEffect(() => {
    const timer = setTimeout(() => index.follow(doc), INDEX_DELAY_MS);
    return () => clearTimeout(timer);
  }, [index, doc]);
  const preview = useEditableLines(visible, active);
  useVertexHandles(preview, index, visible, active);
  useSavedCurveHandles(preview, index, visible, active);
  useLocalEdgeHandles(preview, visible, active);
  useDrawTool(index, visible, active);
  useCornerPreview(visible, active);
  useEdgeTrace(active);
  useEditorMapControls(active);
  useCulDeSacTool(visible, active);
  useReplicaTool(index, visible, active);
  useRoadShift(active);
  useRowOffsetPreview(active);
  useMapGestures(index, visible, active);
  useEditorShortcuts(active);
  return null;
}
