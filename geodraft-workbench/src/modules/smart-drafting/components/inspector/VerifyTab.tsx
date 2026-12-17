import { useEffect, useState } from 'react';
import { Button, Notice, SectionLabel } from '../../../../shared/ui';
import { collectionsFromDocument, useEditor } from '../../../editor';
import { draftedObjects } from '../../adapter/document';
import { getFeedback, verifyDxf, type DxfCheck, type FeedbackSummary } from '../../api/drafting-api';
import { useChecks, useWorkspace } from '../../state/SmartDraftingProvider';
import { Facts } from '../fields';

/** A decision is stored a moment after it is made. */
const FEEDBACK_DELAY_MS = 400;

/** Checks of the DXF file, and how suggestions were judged so far. */
export function VerifyTab({ runId }: { runId: string }) {
  const { state: { doc } } = useEditor(), { run } = useWorkspace(), { decided } = useChecks();
  const [check, setCheck] = useState<{ doc: typeof doc; result: DxfCheck } | null>(null), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<FeedbackSummary | null>(null);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => { getFeedback(runId).then(value => { if (current) setFeedback(value); }).catch(() => {}); }, FEEDBACK_DELAY_MS);
    return () => { current = false; clearTimeout(timer); };
  }, [runId, decided]);

  async function verify() {
    setBusy(true);
    setProblem(null);
    try {
      setCheck({ doc, result: await verifyDxf(runId, { layers: collectionsFromDocument(doc), drafting: draftedObjects(doc) }) });
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  const result = check?.result;
  return <div className="grid gap-3">
    <SectionLabel>DXF check</SectionLabel>
    <p className="text-2xs text-surface-500">Writes the drawing to a DXF in memory, opens it again and compares every line. This proves that the file is right. It does not measure accuracy on the ground.</p>
    <Button size="sm" disabled={busy} onClick={() => void verify()}>{busy ? 'Checking the DXF…' : 'Check the DXF'}</Button>
    {problem && <Notice tone="error">{problem}</Notice>}
    {result && <>
      <Notice tone={result.passed ? 'ok' : 'warn'}>{result.passed ? 'The DXF holds the drawing.' : result.problems.join(' ')}{check.doc !== doc && ' The drawing has changed since this check.'}</Notice>
      <Facts rows={[
        ['Lines matched', `${result.matched} of ${result.lines}`], ['True arcs', `${result.arcs_found} of ${result.arcs_expected}`], ['Dimensions', String(result.dimensions)],
        ['Largest difference', `${(result.max_difference_m * 1000).toFixed(2)} mm`], ['Drawing', `${result.crs.id}, ${result.unit}`],
        result.skipped_layers.length > 0 && ['Left out', `${result.skipped_layers.join(', ')}. The standard export does not have these layers`],
      ]} />
    </>}
    <SectionLabel>Decisions on suggestions</SectionLabel>
    {!feedback?.total && <p className="text-sm text-surface-500">No decisions recorded for this run yet.</p>}
    {!!feedback?.total && <table className="w-full text-2xs tabular-nums">
      <thead className="text-left text-surface-500"><tr>{['Problem and strategy', 'Accepted', 'Adjusted', 'Rejected'].map(name => <th key={name} className="pr-1 font-medium">{name}</th>)}</tr></thead>
      <tbody>{feedback.summary.map(row => <tr key={`${row.condition}/${row.strategy}`} className="border-t border-surface-100">
        <td className="py-1 pr-2">{run?.conditions[row.condition] ?? row.condition}<br /><span className="text-surface-500">{run?.strategies[row.strategy] ?? row.strategy}</span></td>
        <td>{row.accepted}</td><td>{row.adjusted}</td><td>{row.rejected}</td>
      </tr>)}</tbody>
    </table>}
    <p className="text-2xs text-surface-500">These numbers are for reports. They never change a limit or a rule by themselves.</p>
  </div>;
}
