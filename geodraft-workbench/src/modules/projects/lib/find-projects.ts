import type { DrawingSummary, ProjectSummary } from '../../../../shared/projects/project-api';

/** The projects and drawings to list. Every word has to be in the drawing's name or its project's details. A project that has them all itself keeps all its drawings. */
export function findProjects(projects: readonly ProjectSummary[], query: string, showArchived: boolean): ProjectSummary[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return projects.filter(project => showArchived || !project.archived).flatMap(project => {
    const about = [project.name, project.number, project.client, project.location, project.description, ...project.owners].join('\n').toLowerCase();
    const drawings = project.drawings.filter(drawing => showArchived || !drawing.archived);
    if (words.every(word => about.includes(word))) return [{ ...project, drawings }];
    // An ID is found by its beginning, as it stands in file names and in the page header.
    const found = drawings.filter(({ id, name }) => words.every(word => about.includes(word) || name.toLowerCase().includes(word) || id.startsWith(word)));
    return found.length ? [{ ...project, drawings: found }] : [];
  });
}

/** What this person opened last, newest first. */
export function recentDrawings(projects: readonly ProjectSummary[], limit = 5): { project: ProjectSummary; drawing: DrawingSummary }[] {
  return projects.filter(project => !project.archived)
    .flatMap(project => project.drawings.filter(drawing => drawing.openedAt && drawing.ready && !drawing.archived).map(drawing => ({ project, drawing })))
    .sort((a, b) => b.drawing.openedAt!.localeCompare(a.drawing.openedAt!)).slice(0, limit);
}
