import { ParcelPreview } from '../../../modules/run/components/ParcelPreview';
import { useEffect, useMemo, useState } from 'react';
import { Grid2x2, Link2, StickyNote } from 'lucide-react';
import { BasePointLayer, BoundaryDrawLayer } from '../../../modules/boundary';
import { MapViewControls, EditorLayer, EDITABLE_LAYERS } from '../../../modules/editor';
import { FieldOverlay, useField } from '../../../modules/field';
import { LayerLoadingStatus, LayerOverlays, LayerPanel, ROAD_LAYER, useBoundaryBounds } from '../../../modules/layers';
import { MapCanvas, MapToolbar, StreetView, type BasemapId, type ToolbarCard } from '../../../modules/map';
import { NotesLayer, NotesPanel, useNotes } from '../../../modules/notes';
import { ReferencesLayer, ReferencesPanel, useReferences } from '../../../modules/references';
import { useRun } from '../../../modules/run';
import { SectionsLayer, SectionsPanel, useSections } from '../../../modules/sections';
import { CadBaseLayer, DraftedObjects, DraftingFrame, DraftingLayer, useDraftedLayers, useRoadToolsActive, useWorkspace } from '../../../modules/smart-drafting';
import { ClipToggle, ClippedRoadsOverlay, useViewportClip } from '../../../modules/viewport-clip';
import { SavedView } from './SavedView';
import { useMeasurementLines } from './useMeasurementLines';

interface WorkbenchProps {
  /** Whether map clicks edit road lines on the Edit step. Off while the engineer is on another step or drawing the DA. */
  editorActive: boolean;
  /** Whether the Drafting step has the map, for its commands and for the road editing tools between them. */
  draftingActive: boolean;
  /** The step to come back to. */
  step: string;
  basemap: BasemapId;
  onBasemapChange(basemap: BasemapId): void;
  expanded: boolean;
  onToggleExpanded(): void;
}

/** The map and everything drawn on it. */
export function Workbench({ editorActive, draftingActive, step, basemap, onBasemapChange, expanded, onToggleExpanded }: WorkbenchProps) {
  const { runId } = useRun();
  const { scan } = useField();
  const scanId = scan?.id;
  const [preview, setPreview] = useState<{ scanId: string; previousRunId: string } | null>(null);
  useEffect(() => {
    setPreview(previous => !scanId ? null : previous?.scanId === scanId ? previous : { scanId, previousRunId: runId });
  }, [scanId, runId]);
  const showScan = !!preview && preview.scanId === scanId && preview.previousRunId === runId;
  const measurementLines = useMeasurementLines(showScan ? scan?.map ?? null : null);
  const measurementRoadPaths = useMemo(() => measurementLines.map(line => line.points), [measurementLines]);
  const { enabled: clipping } = useViewportClip();
  const fitBounds = useBoundaryBounds();
  const draftedLayers = useDraftedLayers();
  const roadTools = useRoadToolsActive(draftingActive);
  const editing = editorActive || roadTools;
  const { workspace } = useWorkspace(), { available: hasSections, current: section, panelRequests: sectionRequests } = useSections();
  const { available: hasNotes, notes, panelRequests: noteRequests } = useNotes(), { available: hasReferences, panelRequests: referenceRequests } = useReferences();
  const openNotes = notes?.filter(note => !note.resolved).length ?? 0;
  const cards = useMemo(() => showScan ? [] : [
    ...(hasSections ? [{ id: 'sections', name: 'Sections', label: section?.name, icon: Grid2x2, requests: sectionRequests, content: (close: () => void) => <SectionsPanel onLeave={close} /> } satisfies ToolbarCard] : []),
    ...(hasNotes ? [{ id: 'notes', name: 'Notes', label: openNotes ? `Notes (${openNotes})` : undefined, icon: StickyNote, requests: noteRequests, content: (close: () => void) => <NotesPanel onLeave={close} /> } satisfies ToolbarCard] : []),
    ...(hasReferences ? [{ id: 'references', name: 'References', icon: Link2, requests: referenceRequests, content: (close: () => void) => <ReferencesPanel onLeave={close} /> } satisfies ToolbarCard] : []),
  ], [showScan, hasSections, section?.name, sectionRequests, hasNotes, openNotes, noteRequests, hasReferences, referenceRequests]);
  // The editor draws the road lines itself, clipping replaces the plain mapped roads, and Drafting draws the outlines it changed.
  const handledElsewhere = useMemo(() => [...EDITABLE_LAYERS, ...(clipping ? [ROAD_LAYER] : []), ...draftedLayers], [clipping, draftedLayers]);

  return <div className="min-h-[55vh] min-w-0 max-md:order-first">
    <DraftingFrame active={draftingActive}>
      <MapCanvas basemap={basemap} onBasemapChange={onBasemapChange}>
        <SavedView basemap={basemap} step={step} />
        <CadBaseLayer shown={basemap === 'cad'} />
        <MapViewControls active={editing && !showScan} />
      <BoundaryDrawLayer showPreview={!runId} />
        <BasePointLayer />
        {showScan ? <FieldOverlay /> : <>
          <LayerOverlays exclude={handledElsewhere} />
          <LayerLoadingStatus />
          <ParcelPreview />
          <ClippedRoadsOverlay />
          <EditorLayer active={editing} rowUpdates={editorActive || workspace.allows('ROADBOCROW')} />
          <DraftedObjects />
          <DraftingLayer active={draftingActive} />
          <SectionsLayer />
          <ReferencesLayer />
          <NotesLayer />
        </>}
        <StreetView measurement={{ lines: measurementLines, survey: scan?.map, basemap: basemap === 'google' ? 'google' : 'satellite' }} />
        <MapToolbar basemap={basemap} onBasemapChange={onBasemapChange} expanded={expanded}
          onToggleExpanded={onToggleExpanded} fitBounds={showScan ? null : fitBounds} measurementRoadPaths={measurementRoadPaths}
          cards={cards}
          layers={<>
            <LayerPanel editable={EDITABLE_LAYERS} />
            <div className="border-t border-edge pt-1"><ClipToggle /></div>
          </>} />
      </MapCanvas>
    </DraftingFrame>
  </div>;
}
