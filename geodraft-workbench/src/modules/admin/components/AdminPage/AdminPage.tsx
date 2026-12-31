import { useState, type ComponentType } from 'react';
import { DraftingCompass, Users } from 'lucide-react';
import { Card, SegmentedTabs, segmentedPanelId, segmentedTabId, type SegmentedTabItem } from '../../../../shared/ui';
import { PeopleSettings } from '../PeopleSettings';
import { DraftingToolSettings } from '../DraftingToolSettings';

type AdminTab = 'people' | 'drafting-tools';

/** One entry per kind of setting. To add more settings, add a tab here with its own component. */
const TABS: ReadonlyArray<SegmentedTabItem<AdminTab> & { panel: ComponentType }> = [
  { value: 'people', label: 'People', icon: Users, panel: PeopleSettings },
  { value: 'drafting-tools', label: 'Drafting tools', icon: DraftingCompass, panel: DraftingToolSettings },
];

/** The Admin step: settings that apply to everyone who uses this server, one tab for each kind. */
export function AdminPage() {
  const [tab, setTab] = useState<AdminTab>('people');
  const { panel: Shown } = TABS.find(item => item.value === tab)!;

  return <div className="min-h-0 flex-1 overflow-y-auto p-3 md:p-4">
    <Card className="mx-auto max-w-7xl">
      <SegmentedTabs<AdminTab> id="admin" label="Admin settings" variant="underline" size="sm" className="flex px-3 pt-1" items={TABS} value={tab} onChange={setTab} />
      <div role="tabpanel" id={segmentedPanelId('admin', tab)} aria-labelledby={segmentedTabId('admin', tab)} className="p-3 md:p-4"><Shown /></div>
    </Card>
  </div>;
}
