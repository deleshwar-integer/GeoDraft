import { useEffect, useState } from 'react';
import type { Person } from '../../../../shared/auth/auth-api';
import { ACCESS_LEVELS, type AccessLevel, type ProjectMember, type ProjectSummary, type Visibility } from '../../../../shared/projects/project-api';
import { Badge, Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, Field, Notice, SelectField, Spinner } from '../../../shared/ui';
import { changeProject, getMembers, getPeople, setMember } from '../api/projects-api';
import { useProjects } from '../state/ProjectsProvider';

const LABELS: Record<AccessLevel, string> = { viewer: 'Can view', reviewer: 'Can review', editor: 'Can edit', owner: 'Owner' };
const options = ACCESS_LEVELS.map(level => <option key={level} value={level}>{LABELS[level]}</option>);

/** Who can open a project, and what they may do in it. */
export function ShareDialog({ project, onClose }: { project: ProjectSummary; onClose(): void }) {
  const { reload } = useProjects();
  const [members, setMembers] = useState<ProjectMember[] | null>(null);
  const [people, setPeople] = useState<Person[]>([]);
  const [person, setPerson] = useState(''), [access, setAccess] = useState<AccessLevel>('editor');
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);

  async function attempt(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
      setProblem(null);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void attempt(async () => {
      const [all, everyone] = await Promise.all([getMembers(project.id), getPeople()]);
      setMembers(all);
      setPeople(everyone);
    });
  }, [project.id]);

  const change = (id: string, level: AccessLevel | null) => attempt(async () => {
    setMembers(await setMember(project.id, id, level));
    await reload();
  });
  const others = people.filter(item => !members?.some(member => member.id === item.id));

  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Share {project.name}</DialogTitle>
        <DialogDescription>People you add can open every drawing in this project.</DialogDescription>
      </DialogHeader>
      {problem && <Notice tone="error">{problem}</Notice>}
      <Field label="Who can see it" hint="Admins can open every project. That is recorded.">
        <SelectField value={project.visibility} disabled={busy} onValueChange={value => void attempt(async () => {
          await changeProject(project.id, { visibility: value as Visibility });
          await reload();
        })}>
          <option value="private">Private: only the people below</option>
          <option value="team">Team: every engineer can view it</option>
        </SelectField>
      </Field>
      <div className="flex items-end gap-2">
        <Field label="Add a person" className="min-w-0 flex-1">
          <SelectField value={person} disabled={busy || !others.length} onValueChange={setPerson}>
            <option value="">{others.length || !members ? 'Choose a person' : 'Everyone has access already'}</option>
            {others.map(({ id, name, email }) => <option key={id} value={id}>{name} ({email})</option>)}
          </SelectField>
        </Field>
        <SelectField className="w-32" aria-label="Access for the new person" value={access} disabled={busy} onValueChange={value => setAccess(value as AccessLevel)}>{options}</SelectField>
        <Button disabled={busy || !person} onClick={() => void change(person, access).then(() => setPerson(''))}>Add</Button>
      </div>
      {!members ? !problem && <Spinner label="Loading the people" /> : <ul aria-label="People with access" className="grid gap-1.5">
        {members.map(({ id, name, email, access: level, active }) => <li key={id} className="flex items-center gap-2">
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-xs font-semibold text-surface-900">{name} {!active && <Badge tone="neutral">Deactivated</Badge>}</span>
            <span className="block truncate text-2xs text-surface-500">{email}</span>
          </span>
          <SelectField size="sm" className="w-28" aria-label={`Access of ${name}`} value={level} disabled={busy} onValueChange={value => void change(id, value as AccessLevel)}>{options}</SelectField>
          <Button size="sm" variant="secondary" aria-label={`Remove ${name}`} disabled={busy} onClick={() => void change(id, null)}>Remove</Button>
        </li>)}
      </ul>}
    </DialogContent>
  </Dialog>;
}
