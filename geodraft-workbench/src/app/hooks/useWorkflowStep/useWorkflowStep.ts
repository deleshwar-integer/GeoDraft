import { useEffect, useState } from 'react';
import { useRun } from '../../../modules/run';

export type WorkflowStep = 'extract' | 'edit' | 'draft' | 'export' | 'report' | 'admin';

/** The sidebar step. Once roads are extracted the next step is editing them, so a newly opened run moves to Edit. */
export function useWorkflowStep() {
  const { runId } = useRun();
  const [step, setStep] = useState<WorkflowStep>('extract');

  useEffect(() => {
    if (runId) setStep('edit');
  }, [runId]);

  return [step, setStep] as const;
}
