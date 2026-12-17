import { useState } from 'react';
import { PanelRightClose, PanelRightOpen } from 'lucide-react';
import { SegmentedTabs, segmentedPanelId, segmentedTabId } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { useChecks, useWorkspace } from '../../state/SmartDraftingProvider';
import { ChecksTab } from './ChecksTab';
import { PropertiesTab } from './PropertiesTab';
import { ReferencesTab } from './ReferencesTab';
import { VerifyTab } from './VerifyTab';

type Tab = 'properties' | 'checks' | 'references' | 'verify';
const ID = 'drafting-inspector';

/** The panel right of the map. */
export function Inspector() {
  const { status, workspace } = useWorkspace(), { runId } = useRun(), [tab, setTab] = useState<Tab>('properties'), [open, setOpen] = useState(true);
  useChecks();
  const waiting = workspace.checks.open().length, Icon = open ? PanelRightClose : PanelRightOpen;
  return <aside aria-label="Drafting inspector" className="tool-panel-compact flex min-h-0 flex-col border-l border-surface-200 bg-surface-0" style={{ width: open ? 'clamp(260px, 22vw, 330px)' : 34 }}>
    <div className="flex items-center gap-1 border-b border-surface-200 px-1.5 py-1">
      <button type="button" aria-label={open ? 'Fold the inspector' : 'Open the inspector'} aria-expanded={open} onClick={() => setOpen(!open)}
        className="grid size-7 shrink-0 place-items-center rounded-sm text-surface-500 hover:bg-surface-100"><Icon size={15} /></button>
      {open && <SegmentedTabs<Tab> id={ID} label="Inspector" variant="underline" size="sm" fill value={tab} onChange={setTab} className="min-w-0 flex-1" items={[
        { value: 'properties', label: 'Properties' }, { value: 'checks', label: 'Checks', badge: waiting }, { value: 'references', label: 'References' }, { value: 'verify', label: 'Verify' },
      ]} />}
    </div>
    {open && <div role="tabpanel" id={segmentedPanelId(ID, tab)} aria-labelledby={segmentedTabId(ID, tab)} className="min-h-0 flex-1 overflow-y-auto p-3">
      {status !== 'ready' ? <p className="text-sm text-surface-500">Nothing to show until the run is ready.</p>
        : tab === 'properties' ? <PropertiesTab /> : tab === 'checks' ? <ChecksTab /> : tab === 'references' ? <ReferencesTab runId={runId} /> : <VerifyTab runId={runId} />}
    </div>}
  </aside>;
}
