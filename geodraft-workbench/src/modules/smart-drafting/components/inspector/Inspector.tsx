import { SegmentedTabs, segmentedPanelId, segmentedTabId } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { useChecks, useWorkspace } from '../../state/SmartDraftingProvider';
import type { InspectorTab } from '../../state/workspace';
import { LayerTree } from '../LayerTree';
import { ChecksTab } from './ChecksTab';
import { PropertiesTab } from './PropertiesTab';
import { ReferencesTab } from './ReferencesTab';
import { VerifyTab } from './VerifyTab';

const ID = 'drafting-inspector';

/** What there is to know about the drawing, one tab at a time. The tabs stay in sight while the column scrolls. */
export function Inspector() {
  const { workspace, tab: chosen } = useWorkspace(), { runId } = useRun(), layers = workspace.allows('LAYER'), tab = chosen === 'layers' && !layers ? 'properties' : chosen;
  useChecks();
  return <section aria-label="Drafting inspector">
    <div className="sticky top-0 z-10 bg-surface-0">
      <SegmentedTabs<InspectorTab> id={ID} label="Inspector" variant="underline" size="sm" scroll value={tab} onChange={workspace.showTab} items={[
        { value: 'properties', label: 'Properties' }, ...(layers ? [{ value: 'layers' as const, label: 'Layers' }] : []),
        { value: 'checks', label: 'Checks', badge: workspace.checks.open().length }, { value: 'references', label: 'References' }, { value: 'verify', label: 'Verify' },
      ]} />
    </div>
    <div role="tabpanel" id={segmentedPanelId(ID, tab)} aria-labelledby={segmentedTabId(ID, tab)} className="pt-3">
      {tab === 'properties' ? <PropertiesTab /> : tab === 'layers' ? <LayerTree /> : tab === 'checks' ? <ChecksTab /> : tab === 'references' ? <ReferencesTab runId={runId} /> : <VerifyTab runId={runId} />}
    </div>
  </section>;
}
