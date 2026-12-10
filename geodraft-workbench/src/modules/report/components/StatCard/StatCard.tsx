import { GlowCard } from '../../../../shared/ui';
import type { ReportStat } from '../../lib/report-model';

/** One headline number. The portal's GlowCard lights the edge nearest the pointer, as on its dashboard widgets. */
export function StatCard({ stat }: { stat: ReportStat }) {
  return <GlowCard glow="ultra" spotlight="low" size="md" className="flex flex-col gap-1">
    <span className="text-[11px] font-bold uppercase tracking-[0.5px] text-surface-500">{stat.label}</span>
    <span className="flex items-baseline gap-1">
      <span className="text-2xl font-bold tabular-nums text-surface-900">{stat.value}</span>
      {stat.unit && <span className="text-xs text-surface-500">{stat.unit}</span>}
    </span>
  </GlowCard>;
}
