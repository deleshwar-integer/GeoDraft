import type { ProjectSummary } from '../../../../shared/projects/project-api';

/** The lists of the Projects page, without empty ones. Every project is in exactly one. */
export function groupProjects(projects: readonly ProjectSummary[]) {
  const group = ({ member, access, visibility }: ProjectSummary) =>
    member ? access === 'owner' ? 'My projects' : 'Shared with me' : visibility === 'team' ? 'Team projects' : 'Other private projects (admin)';
  return ['My projects', 'Shared with me', 'Team projects', 'Other private projects (admin)']
    .map(title => ({ title, items: projects.filter(project => group(project) === title) }))
    .filter(({ items }) => items.length);
}
