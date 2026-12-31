import { includesAccess } from '../../../../shared/projects/project-api';
import { Field, SelectField } from '../../../shared/ui';
import { useProjects } from '../state/ProjectsProvider';

/** Which project the next extraction is saved in. */
export function ProjectSelect({ disabled }: { disabled?: boolean }) {
  const { available, projects, target, chooseTarget } = useProjects();
  if (!available) return null;
  const choices = (projects ?? []).filter(project => !project.personal && !project.archived && includesAccess(project.access, 'editor'));
  return <Field label="Save in project">
    <SelectField value={target?.personal ? '' : target?.id ?? ''} disabled={disabled} onValueChange={chooseTarget}>
      <option value="">My drawings</option>
      {choices.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
    </SelectField>
  </Field>;
}
