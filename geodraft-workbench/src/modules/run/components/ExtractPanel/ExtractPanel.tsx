import { useEffect, type ReactNode } from 'react';
import { FolderOpen, Route } from 'lucide-react';
import { segmentedPanelId, segmentedTabId, Section, SegmentedTabs, type SegmentedTabItem } from '../../../../shared/ui';
import { BasePointPicker, BoundaryPicker, useBoundary } from '../../../boundary';
import { CadSettings } from '../../../cad';
import { FieldLocationPicker, FieldPanel } from '../../../field';
import { RunForm } from '../RunForm';
import { RunStatus } from '../RunStatus';
import { SavedRunForm } from '../SavedRunForm';

/** The sections of the Extract step, one tab each. */
export type ExtractTab = 'extraction' | 'runs';

const TABS: ReadonlyArray<SegmentedTabItem<ExtractTab>> = [
  { value: 'extraction', label: 'Extraction', icon: Route },
  { value: 'runs', label: 'Runs', icon: FolderOpen },
];
const TABS_ID = 'extract-tabs';

/**
 * Every panel stays mounted and the inactive ones are hidden, so what was typed or chosen in a tab (the chosen
 * file, the base point being edited) is still there when the tab comes back.
 */
function TabPanel({ tab, active, children }: { tab: ExtractTab; active: ExtractTab; children: ReactNode }) {
  return <div
    role="tabpanel"
    id={segmentedPanelId(TABS_ID, tab)}
    aria-labelledby={segmentedTabId(TABS_ID, tab)}
    hidden={tab !== active}
    className="grid grid-cols-1 gap-3"
  >{children}</div>;
}

/**
 * Sidebar content for the Extract step. The first tab holds everything that goes into one extraction, top to
 * bottom in the order it is filled in; the second reopens a finished run. A new feature gets a new Section in
 * the tab it belongs to, or a new tab here. Every grid has one minmax(0, 1fr) column, so long text in a
 * control shrinks to the panel instead of widening it.
 */
export function ExtractPanel({ tab, onTabChange }: { tab: ExtractTab; onTabChange(tab: ExtractTab): void }) {
  const { stopDrawing, stopPicking } = useBoundary();

  // Drawing the DA and picking the base point both start from the Extraction tab; leaving it ends them,
  // so a map click never edits something the engineer can no longer see.
  useEffect(() => {
    if (tab === 'extraction') return;
    stopDrawing();
    stopPicking();
  }, [tab, stopDrawing, stopPicking]);

  return <div className="grid grid-cols-1 gap-3">
    <SegmentedTabs id={TABS_ID} label="Extract sections" items={TABS} value={tab} onChange={onTabChange} variant="underline" size="sm" fill />
    <TabPanel tab="extraction" active={tab}>
      <Section title="Field measurements" description="Survey GeoPackage → road lines to extract against">
        <FieldPanel />
      </Section>
      <Section title="Extraction settings" description="Project area and CAD base point">
        <FieldLocationPicker />
        <BoundaryPicker />
        <BasePointPicker />
      </Section>
      <Section title="AutoCAD coordinate settings" description="Coordinate system and drawing unit of the DXF">
        <CadSettings />
      </Section>
      <Section title="Run extraction" description="Street network, then the data source">
        <RunForm />
      </Section>
    </TabPanel>
    <TabPanel tab="runs" active={tab}>
      <Section title="Open a finished run" description="Reopen a run the engine already completed">
        <SavedRunForm />
      </Section>
      <Section title="Run status">
        <RunStatus />
      </Section>
    </TabPanel>
  </div>;
}
