import { useMemo, useState } from 'react';
import { Badge, Button, Notice, SectionLabel, SelectField, TextInput } from '../../../../shared/ui';
import { cn } from '../../../../shared/lib/cn';
import { chosenCandidate } from '../../adapter/suggestions';
import type { Candidate, Grade, Severity } from '../../api/drafting-api';
import { describeImpact } from '../../core/commands/prompt';
import { formatLength } from '../../core/geo/units';
import { useChecks, useSession, useWorkspace } from '../../state/SmartDraftingProvider';
import type { Found } from '../../state/checks';
import { Facts } from '../fields';

const TONES: Record<Severity, 'error' | 'warning' | 'neutral'> = { high: 'error', medium: 'warning', low: 'neutral' };
const EVIDENCE: Record<string, string> = {
  geometry: 'The drawing itself', verified: 'Verified measurement', usable: 'Reference with a stated accuracy', weak: 'Weak reference, position not verified', rejected: 'Reference that cannot be used',
};
export const evidenceText = (evidence: string) => EVIDENCE[evidence as Grade | 'geometry'] ?? evidence;
/** More rows than this make the panel slow and nobody reads them. */
const MAX_ROWS = 150;

/** Parameters and limits of a correction, in the drawing's unit where they are lengths. */
function parameterRows(parameters: Record<string, unknown>, length: (metres: number) => string) {
  return Object.entries(parameters).filter(([name, value]) => name !== 'fixed_anchors' && (typeof value === 'number' || typeof value === 'string')).map(([name, value]) => {
    const metres = name.endsWith('_m') && typeof value === 'number', label = name.replace(/_(m|deg)$/, '').replace(/_/g, ' ');
    return [label[0].toUpperCase() + label.slice(1), metres ? length(value) : name.endsWith('_deg') ? `${value}°` : String(value)] as const;
  });
}

function FindingDetail({ item }: { item: Found }) {
  const { workspace, revision } = useWorkspace(), { focus } = useChecks(), { checks, session } = workspace, [note, setNote] = useState('');
  const { explanation } = item, length = (metres: number) => formatLength(metres, workspace.unit());
  const candidate: Candidate | null = item.candidates[focus?.candidate ?? -1] ?? chosenCandidate(item), outdated = checks.outdated(item);
  // The rules run again here on the drawing as it is now, not as it was when the problem was found.
  const ready = useMemo(() => checks.plan(item, candidate), [checks, item, candidate, revision, session.settings.rules]);
  const metric = (name: string) => candidate ? candidate.metrics[name] ?? null : null, value = (metres: number | null) => metres === null ? 'None' : length(metres);
  return <div className="grid gap-2.5 rounded-md border border-brand-500 bg-surface-0 p-2.5">
    <Facts rows={[
      ['Detected', explanation.condition], ['Verified width', explanation.verified_width_m === null ? 'None for this place' : length(explanation.verified_width_m)],
      ['Strategy', candidate?.title ?? explanation.strategy],
      candidate && ['Sideways move', value(metric('max_displacement_m'))], candidate && !!metric('end_move_m') && ['End moves', value(metric('end_move_m'))],
      candidate && !!metric('width_change_m') && ['Width changes', value(metric('width_change_m'))],
      candidate && ['Fixed anchors', String(candidate.parameters.fixed_anchors ?? metric('anchors_kept') ?? 'None')],
      ['Evidence', evidenceText(candidate?.evidence ?? item.evidence)], ['Reason', candidate && !candidate.chosen ? candidate.reason : explanation.reason],
      ...(candidate ? parameterRows(candidate.parameters, length) : []),
      ['Action', outdated ? 'Check again' : ready && !ready.verdict.blocked ? 'Accept, adjust or reject' : 'Review by hand'],
    ]} />
    {item.candidates.length > 1 && <SelectField size="sm" aria-label="Correction to preview" value={String(item.candidates.indexOf(candidate!))} onValueChange={index => checks.focus(item.id, Number(index))}>
      {item.candidates.map((option, index) => <option key={index} value={index}>{`${option.title}${option.chosen ? ' (suggested)' : option.valid ? '' : ' (breaks a rule)'}`}</option>)}
    </SelectField>}
    {outdated && <Notice tone="warn" action={<Button size="xs" variant="secondary" onClick={() => workspace.analyze(item.line_ids)}>Check again</Button>}>This line changed after the problem was found.</Notice>}
    {candidate && !candidate.valid && <Notice tone="warn">{candidate.violations.join(' ')}</Notice>}
    {ready && <p className="text-2xs text-surface-600">{describeImpact({ length }, ready.verdict)}</p>}
    {ready?.verdict.blocked && <Notice tone="warn">A rule does not allow this correction, so the line stays as it is.</Notice>}
    <TextInput className="h-7 text-xs" value={note} maxLength={500} placeholder="Note for a rejection (optional)" aria-label="Note for a rejection" onChange={event => setNote(event.target.value)} />
    <div className="flex flex-wrap gap-1.5">
      {candidate && <>
        <Button size="sm" disabled={!ready || ready.verdict.blocked} onClick={() => checks.accept(item, candidate)}>Accept</Button>
        <Button size="sm" variant="secondary" disabled={!ready || ready.verdict.blocked} title="Apply it, then finish it with the grips" onClick={() => checks.accept(item, candidate, true)}>Adjust</Button>
      </>}
      <Button size="sm" variant="secondary" onClick={() => checks.reject(item, candidate, note.trim())}>Reject</Button>
    </div>
    <p className="text-2xs text-surface-500">On the map: green is after, dashed red is before.</p>
  </div>;
}

/** Problems found in the drawing, and what to do about each one. */
export function ChecksTab() {
  const { workspace, run } = useWorkspace(), { running, problem, checkedAt, scope, focus } = useChecks(), { selection } = useSession(), { checks, session } = workspace;
  const [type, setType] = useState(''), [only, setOnly] = useState<'' | 'correctable' | 'manual'>('');
  const open = checks.open();
  const shown = open.filter(item => (!type || item.type === type) && (!only || (only === 'manual') === (item.strategy === 'manual_qc')));
  const types = [...new Set(open.map(item => item.type))].sort(), correctable = shown.filter(item => item.strategy !== 'manual_qc' && !checks.outdated(item));
  const show = (item: Found) => {
    checks.focus(focus?.id === item.id ? null : item.id);
    if (focus?.id === item.id) return;
    const box = workspace.drawing().bounds(item.line_ids), at = item.at && workspace.drawing().frame.toLocal(item.at), reach = 25;
    if (at) workspace.zoom({ minX: at[0] - reach, minY: at[1] - reach, maxX: at[0] + reach, maxY: at[1] + reach }); else if (box) workspace.zoom(box);
  };

  return <div className="grid gap-3">
    {workspace.allows('ANALYZE') ? <div className="flex flex-wrap gap-1.5">
      <Button size="sm" disabled={running} onClick={() => void checks.run('view')}>Check the view</Button>
      <Button size="sm" variant="secondary" disabled={running} onClick={() => void checks.run('all')}>Whole drawing</Button>
      <Button size="sm" variant="secondary" disabled={running || !selection.ids.length} onClick={() => workspace.analyze(selection.ids)}>Selection</Button>
    </div>
      : <Notice>ANALYZE is switched off by the administrator, so the drawing is not checked.</Notice>}
    {running && <p role="status" className="text-sm text-surface-500">Checking the geometry…</p>}
    {problem && <Notice tone="error">{problem}</Notice>}
    {checkedAt && <>
      <p className="text-2xs text-surface-500">{open.length} open in {scope}, checked at {checkedAt.toLocaleTimeString()}. Checking never changes the drawing.</p>
      <div className="grid grid-cols-2 gap-1.5">
        <SelectField size="sm" aria-label="Kind of problem" value={type} onValueChange={setType}>
          <option value="">All problems</option>
          {types.map(name => <option key={name} value={name}>{`${run?.conditions[name] ?? name} (${open.filter(item => item.type === name).length})`}</option>)}
        </SelectField>
        <SelectField size="sm" aria-label="Kind of result" value={only} onValueChange={value => setOnly(value as typeof only)}>
          <option value="">All results</option><option value="correctable">With a suggestion</option><option value="manual">Manual review</option>
        </SelectField>
      </div>
      {type && correctable.length > 1 && <Button size="sm" variant="outline" onClick={() => checks.acceptMany(correctable)}>Accept these {correctable.length} in one step</Button>}
      {!shown.length && <p className="text-sm text-surface-500">Nothing to show here.</p>}
    </>}
    {!checkedAt && !running && <p className="text-sm text-surface-500">Find gaps, overshoots, duplicate vertices, wrong widths and other problems. Each comes with a suggested correction when there is a safe one.</p>}
    <ul className="grid gap-1.5">
      {shown.slice(0, MAX_ROWS).map(item => <li key={item.id} className="grid gap-1.5">
        <button type="button" aria-expanded={focus?.id === item.id} onClick={() => show(item)}
          className={cn('grid gap-0.5 rounded-md border border-surface-200 px-2 py-1.5 text-left text-xs hover:bg-surface-50', checks.outdated(item) && 'opacity-60')}>
          <span className="flex items-center justify-between gap-2"><strong className="min-w-0 truncate text-surface-800">{item.title}</strong><Badge tone={TONES[item.severity]}>{item.severity}</Badge></span>
          <span className="text-surface-600">{item.message}</span>
          <span className="text-2xs text-surface-500">{checks.outdated(item) ? 'Out of date' : item.strategy === 'manual_qc' ? 'Review by hand' : run?.strategies[item.strategy]}</span>
        </button>
        {focus?.id === item.id && <FindingDetail item={item} />}
      </li>)}
    </ul>
    {shown.length > MAX_ROWS && <p className="text-2xs text-surface-500">The first {MAX_ROWS} of {shown.length}. Choose a kind of problem, or check a smaller area, to see the rest.</p>}
    {session.settings.confirmEdits || <SectionLabel>Edits apply without asking</SectionLabel>}
  </div>;
}
