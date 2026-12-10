import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../../shared/ui';
import { humanize, type FlagGroup } from '../../lib/report-model';

/** The review flags the engine raised, grouped by kind with a count each. */
export function FlagsCard({ groups, total }: { groups: FlagGroup[]; total: number }) {
  return <Card>
    <CardHeader>
      <CardTitle>Review flags</CardTitle>
      <CardDescription>
        {total === 0 ? 'No road needs review.' : `${total.toLocaleString('en-US')} flags across ${groups.length} kinds, most common first.`}
      </CardDescription>
    </CardHeader>
    {groups.length > 0 && <CardContent>
      <ul className="grid divide-y divide-surface-100">
        {groups.map(group => <li key={group.flag} className="flex items-start justify-between gap-3 py-2 text-[13px]">
          <div className="min-w-0">
            <p className="font-semibold text-surface-900">{humanize(group.flag)}</p>
            {group.detail && <p className="text-surface-500">{group.detail}</p>}
          </div>
          <Badge tone="warning" className="tabular-nums">{group.count.toLocaleString('en-US')}</Badge>
        </li>)}
      </ul>
    </CardContent>}
  </Card>;
}
