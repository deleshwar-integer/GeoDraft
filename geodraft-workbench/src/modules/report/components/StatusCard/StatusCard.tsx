import { Badge, Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../../../shared/ui';
import { humanize, statusTone, type StatusRow } from '../../lib/report-model';

interface StatusCardProps {
  title: string;
  description: string;
  rows: StatusRow[];
}

/** A titled list of checks, each with its status as a badge. */
export function StatusCard({ title, description, rows }: StatusCardProps) {
  return <Card>
    <CardHeader>
      <CardTitle>{title}</CardTitle>
      <CardDescription>{description}</CardDescription>
    </CardHeader>
    <CardContent>
      {rows.length === 0
        ? <p className="text-[13px] text-surface-500">The engine did not report any.</p>
        : <ul className="grid divide-y divide-surface-100">
          {rows.map(row => <li key={row.label} className="flex items-center justify-between gap-3 py-2 text-[13px]">
            <span className="min-w-0 text-surface-700">{row.label}</span>
            <Badge tone={statusTone(row.status)}>{humanize(row.status)}</Badge>
          </li>)}
        </ul>}
    </CardContent>
  </Card>;
}
