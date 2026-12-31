import { useCallback, useEffect, useRef, useState } from 'react';
import { useRun } from '../../../modules/run';

export type WorkflowStep = 'projects' | 'extract' | 'edit' | 'draft' | 'export' | 'report' | 'admin';

/** The steps that work on the open drawing. A drawing opens on the one it was left on. */
const WORK_STEPS: readonly WorkflowStep[] = ['edit', 'draft', 'export', 'report'];

/** The sidebar step. A drawing opens where the person left it, and one they never opened starts with editing. */
export function useWorkflowStep(first: WorkflowStep, available: readonly { id: WorkflowStep }[]) {
  const { drawingId, view } = useRun();
  const [step, showStep] = useState<WorkflowStep>(first);
  const [workStep, setWorkStep] = useState<WorkflowStep>('edit');
  const steps = useRef(available);
  useEffect(() => { steps.current = available; });

  const setStep = useCallback((next: WorkflowStep) => {
    showStep(next);
    if (WORK_STEPS.includes(next)) setWorkStep(next);
  }, []);

  useEffect(() => {
    if (!drawingId) return;
    const left = steps.current.find(({ id }) => id === view?.step)?.id;
    setStep(left && WORK_STEPS.includes(left) ? left : 'edit');
  }, [drawingId, view, setStep]);

  return { step, setStep, workStep, resume: useCallback(() => showStep(workStep), [workStep]) };
}
