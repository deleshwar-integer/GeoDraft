import { RefreshCw } from 'lucide-react';
import { Badge, Button, Notice } from '../../../../shared/ui';
import { useRun } from '../../../run';
import { useRunReport } from '../../hooks/useRunReport';
import { humanize, statusTone } from '../../lib/report-model';
import { FlagsCard } from '../FlagsCard';
import { ReportSkeleton } from '../ReportSkeleton';
import { RoadsCard } from '../RoadsCard';
import { StatCard } from '../StatCard';
import { StatusCard } from '../StatusCard';

/** The Report step: what the engine found for the open run, laid out like the portal's report pages. */
export function ReportPage() {
  const { runId, busy } = useRun();
  const { state, reload } = useRunReport(runId, busy);

  return <div className="min-h-0 flex-1 overflow-y-auto p-4 md:p-6">
    <div className="mx-auto grid max-w-6xl gap-4">
      {state.status === 'idle' && <Notice>Extract roads or open a saved run first. Its report appears here.</Notice>}
      {state.status === 'loading' && <ReportSkeleton />}
      {state.status === 'error' && <Notice tone="error"
        action={<Button size="sm" variant="secondary" onClick={reload}>Try again</Button>}>{state.message}</Notice>}
      {state.status === 'ready' && <>
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <Badge tone={statusTone(state.view.status)}>{humanize(state.view.status)}</Badge>
          {state.view.networkStatus && <Badge tone={statusTone(state.view.networkStatus)}>
            Road network {state.view.networkStatus}
          </Badge>}
          {state.view.metricCrs && <Badge tone="outline">{state.view.metricCrs}</Badge>}
          {state.view.timestamp && <span className="text-surface-500">
            Run finished {new Date(state.view.timestamp).toLocaleString()}
          </span>}
          <Button size="sm" variant="secondary" className="ml-auto" onClick={reload}>
            <RefreshCw size={14} aria-hidden="true" /> Refresh
          </Button>
        </div>

        {state.view.warnings.length > 0 && <div className="grid gap-2">
          {state.view.warnings.map(warning => <Notice key={warning} tone="warn">{warning}</Notice>)}
        </div>}

        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
          {state.view.stats.map(stat => <StatCard key={stat.id} stat={stat} />)}
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <StatusCard title="Source coverage" description="Where the roads and buildings came from, and how complete each source is."
            rows={state.view.coverage} />
          <StatusCard title="CAD validation" description="Checks on the coordinates written to the drawing."
            rows={state.view.validation} />
        </div>

        <FlagsCard groups={state.view.flagGroups} total={state.view.flagCount} />
        <RoadsCard roads={state.view.roads} />
      </>}
    </div>
  </div>;
}
