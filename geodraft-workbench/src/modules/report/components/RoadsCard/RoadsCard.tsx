import { useMemo, useState } from 'react';
import {
  Badge, Card, CardContent, CardDescription, CardHeader, CardTitle, SearchInput,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '../../../../shared/ui';
import { filterRoads, formatDecimal, humanize, statusTone, type RoadRow } from '../../lib/report-model';

/** Every measured road, filterable by name, id or highway class. */
export function RoadsCard({ roads }: { roads: RoadRow[] }) {
  const [query, setQuery] = useState('');
  const shown = useMemo(() => filterRoads(roads, query), [roads, query]);

  return <Card>
    <CardHeader className="sm:flex-row sm:items-end sm:justify-between">
      <div className="grid gap-1">
        <CardTitle>Road measurements</CardTitle>
        <CardDescription>
          {query.trim() ? `${shown.length} of ${roads.length} roads match.` : `${roads.length} roads measured.`}
        </CardDescription>
      </div>
      <SearchInput aria-label="Filter roads" placeholder="Filter by name, id or class" value={query}
        onChange={event => setQuery(event.target.value)} className="w-full sm:w-64" />
    </CardHeader>
    <CardContent>
      {shown.length === 0
        ? <p className="py-6 text-center text-[13px] text-surface-500">{roads.length === 0 ? 'The engine did not report road measurements.' : 'No road matches that filter.'}</p>
        : <div className="max-h-[28rem] overflow-auto rounded-md border border-surface-200">
          <Table>
            <TableHeader className="sticky top-0">
              <TableRow>
                <TableHead>Road</TableHead>
                <TableHead>Class</TableHead>
                <TableHead className="text-right">Length (m)</TableHead>
                <TableHead className="text-right">Width (m)</TableHead>
                <TableHead>Confidence</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map(road => <TableRow key={road.id}>
                <TableCell className="px-3">
                  <span className="block font-medium text-surface-900">{road.name}</span>
                  <span className="block font-mono text-[11px] text-surface-500">{road.id}</span>
                </TableCell>
                <TableCell className="px-3 text-surface-700">{road.highway}</TableCell>
                <TableCell className="px-3 text-right tabular-nums">{formatDecimal(road.lengthM, 1)}</TableCell>
                <TableCell className="px-3 text-right tabular-nums">{formatDecimal(road.widthM, 1)}</TableCell>
                <TableCell className="px-3">
                  <Badge tone={road.needsVerification ? 'warning' : statusTone(road.confidence)}>
                    {road.needsVerification ? 'Needs check' : humanize(road.confidence)}
                  </Badge>
                </TableCell>
              </TableRow>)}
            </TableBody>
          </Table>
        </div>}
    </CardContent>
  </Card>;
}
