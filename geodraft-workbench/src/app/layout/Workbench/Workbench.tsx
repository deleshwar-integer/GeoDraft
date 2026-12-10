import { useEffect, useMemo, useState } from 'react';
import { BasePointLayer, BoundaryDrawLayer } from '../../../modules/boundary';
import { EditorLayer, EDITABLE_LAYERS, isEditableLayer, useEditor } from '../../../modules/editor';
import { FieldOverlay, useField } from '../../../modules/field';
import { layerKey, LayerOverlays, LayerPanel, layerStyle, ROAD_LAYER, useBoundaryBounds, useLayers } from '../../../modules/layers';
import { MapCanvas, MapToolbar, StreetView, type BasemapId } from '../../../modules/map';
import type { LngLat } from '../../../shared/types/geo';
import { useRun } from '../../../modules/run';
import { ClipToggle, ClippedRoadsOverlay, useViewportClip } from '../../../modules/viewport-clip';

interface WorkbenchProps {
  /** Whether map clicks edit road lines. Off while the engineer is on another step or drawing the DA. */
  editorActive: boolean;
  basemap: BasemapId;
  onBasemapChange(basemap: BasemapId): void;
  expanded: boolean;
  onToggleExpanded(): void;
}

/** The map and everything drawn on it. */
export function Workbench({ editorActive, basemap, onBasemapChange, expanded, onToggleExpanded }: WorkbenchProps) {
  const { runId } = useRun();
  const { state: { doc } } = useEditor();
  const { layers } = useLayers();
  const { scan } = useField();
  const scanId = scan?.id;
  const [preview, setPreview] = useState<{ scanId: string; previousRunId: string } | null>(null);
  useEffect(() => {
    setPreview(previous => !scanId ? null : previous?.scanId === scanId ? previous : { scanId, previousRunId: runId });
  }, [scanId, runId]);
  const showScan = !!preview && preview.scanId === scanId && preview.previousRunId === runId;
  const measurementLines = useMemo(() => {
    const visible = layers.filter(layer => layer.enabled);
    const enabled = new Set(visible.map(layer => layerKey(layer.entry.name)));
    const features = showScan
      ? (scan?.map.features ?? []).flatMap(feature => {
        const kind = feature.properties?.feature;
        return kind === 'BOC' || kind === 'ROW'
          ? [{ feature, color: layerStyle(kind === 'BOC' ? 'plat_boc_edges' : 'plat_row_edges').color, dashed: true }]
          : [];
      })
      : visible.filter(layer => !isEditableLayer(layerKey(layer.entry.name))).flatMap(layer =>
        (layer.data?.features ?? []).map(feature => ({ feature, color: layerStyle(layerKey(layer.entry.name)).color, dashed: false })));
    const paths = features.flatMap(({ feature: { geometry }, color, dashed }) => {
      const parts = geometry?.type === 'LineString' ? [geometry.coordinates]
        : geometry?.type === 'MultiLineString' ? geometry.coordinates : [];
      return parts.map(part => ({ points: part.map(([x, y]): LngLat => [x, y]), color, dashed }));
    });
    if (!showScan) {
      for (const id of doc.order) {
        const line = doc.lines[id];
        if (enabled.has(line.layer) || line.manual) paths.push({ points: line.points, color: layerStyle(line.layer).color, dashed: line.properties.position_status === 'auto_preview' });
      }
    }
    return paths;
  }, [doc, layers, scan, showScan]);
  const measurementRoadPaths = useMemo(() => measurementLines.map(line => line.points), [measurementLines]);
  const { enabled: clipping } = useViewportClip();
  const fitBounds = useBoundaryBounds();
  // The editor draws the road lines itself, and clipping replaces the plain mapped roads.
  const handledElsewhere = useMemo(() => [...EDITABLE_LAYERS, ...(clipping ? [ROAD_LAYER] : [])], [clipping]);

  return <div className="min-h-[55vh] min-w-0 max-md:order-first">
    <MapCanvas basemap={basemap}>
      <BoundaryDrawLayer showPreview={!runId} />
      <BasePointLayer />
      {showScan ? <FieldOverlay /> : <>
        <LayerOverlays exclude={handledElsewhere} />
        <ClippedRoadsOverlay />
        <EditorLayer active={editorActive} />
      </>}
      <StreetView measurement={{ lines: measurementLines, survey: scan?.map, basemap: basemap === 'google' ? 'google' : 'satellite' }} />
      <MapToolbar basemap={basemap} onBasemapChange={onBasemapChange} expanded={expanded}
        onToggleExpanded={onToggleExpanded} fitBounds={showScan ? null : fitBounds} measurementRoadPaths={measurementRoadPaths}
        layers={<>
          <LayerPanel editable={EDITABLE_LAYERS} />
          <div className="border-t border-edge pt-1"><ClipToggle /></div>
        </>} />
    </MapCanvas>
  </div>;
}
