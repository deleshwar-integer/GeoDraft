import { useState, type FormEvent } from 'react';
import { DETAIL_LIMITS, type ProjectDetails, type ProjectSummary } from '../../../../shared/projects/project-api';
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Field, Notice, Textarea, TextInput } from '../../../shared/ui';
import { changeProject, createProject } from '../api/projects-api';
import { useProjects } from '../state/ProjectsProvider';

const EMPTY: ProjectDetails = { name: '', number: '', client: '', location: '', description: '' };
const LINES = [['number', 'Project number'], ['client', 'Client'], ['location', 'Location']] as const;

/** Create a project, or change the name and details of the given one. */
export function ProjectDialog({ project, onClose }: { project: ProjectSummary | null; onClose(): void }) {
  const { reload } = useProjects();
  const [details, setDetails] = useState<ProjectDetails>(() => {
    const { name, number, client, location, description } = project ?? EMPTY;
    return { name, number, client, location, description };
  });
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const set = (key: keyof ProjectDetails) => (event: { target: { value: string } }) => setDetails(now => ({ ...now, [key]: event.target.value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      await (project ? changeProject(project.id, details) : createProject(details));
      await reload();
      onClose();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="max-w-md" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>{project ? 'Project details' : 'New project'}</DialogTitle></DialogHeader>
      <form className="grid gap-3" onSubmit={event => void submit(event)}>
        {problem && <Notice tone="error">{problem}</Notice>}
        <Field label="Project name" hint={project ? undefined : 'Only you can see it until you share it.'}>
          <TextInput autoFocus required maxLength={DETAIL_LIMITS.name} value={details.name} onChange={set('name')} />
        </Field>
        {LINES.map(([key, label]) => <Field key={key} label={`${label} (optional)`}>
          <TextInput maxLength={DETAIL_LIMITS[key]} value={details[key]} onChange={set(key)} />
        </Field>)}
        <Field label="Description (optional)">
          <Textarea rows={3} maxLength={DETAIL_LIMITS.description} value={details.description} onChange={set('description')} />
        </Field>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy || !details.name.trim()}>{project ? 'Save' : 'Create'}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
