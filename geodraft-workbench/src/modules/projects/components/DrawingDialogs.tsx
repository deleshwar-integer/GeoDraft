import type { DrawingSummary } from '../../../../shared/projects/project-api';
import { copyDrawing, renameDrawing } from '../api/projects-api';
import { useProjects } from '../state/ProjectsProvider';
import { NameDialog } from './NameDialog';

interface DrawingDialogProps { drawing: Pick<DrawingSummary, 'id' | 'name'>; onClose(): void }

export function RenameDrawingDialog({ drawing: { id, name }, onClose }: DrawingDialogProps) {
  const { reload } = useProjects();
  return <NameDialog title="Rename drawing" label="Drawing name" initial={name} action="Rename" onClose={onClose}
    onSubmit={async value => { await renameDrawing(id, value); await reload(); }} />;
}

/** AutoCAD's Save As: a drawing of its own that starts from what is saved in this one. */
export function CopyDrawingDialog({ drawing: { id, name }, waiting, onCopied, onClose }: DrawingDialogProps & { waiting?: string | null; onCopied?(id: string): void }) {
  const { reload } = useProjects();
  return <NameDialog title="Save as copy" label="Name of the copy" initial={`${name} copy`.slice(0, 120)} action="Save copy" waiting={waiting} onClose={onClose}
    hint="The copy is in the same project. Later edits in one do not change the other."
    onSubmit={async value => {
      const copy = await copyDrawing(id, value);
      await reload();
      onCopied?.(copy.id);
    }} />;
}
