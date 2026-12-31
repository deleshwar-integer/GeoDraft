import { useEffect, useState } from 'react';
import { useRun } from '../../../modules/run';

export type WorkflowStep = 'projects' | 'extract' | 'edit' | 'draft' | 'export' | 'report' | 'admin';

/** The sidebar step. Once roads are extracted the next step is editing them, so a newly opened run moves to Edit. */
export function useWorkflowStep(first: WorkflowStep) {
  const { runId } = useRun();
  const [step, setStep] = useState<WorkflowStep>(first);

  useEffect(() => {
    if (runId) setStep('edit');
  }, [runId]);

  return [step, setStep] as const;
}
